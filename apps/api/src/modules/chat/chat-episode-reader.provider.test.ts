import { describe, expect, it, vi } from 'vitest';

import { ChatEpisodeReaderProvider } from './chat-episode-reader.provider.js';

const CONV_ID = '11111111-1111-4111-8111-111111111111';
const USER_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const GAP_MS = 12 * 60_000;

/** Создаёт сырую строку сообщения в формате Prisma для моков `ChatEpisodeReaderProvider`. */
function rawMsg(
  id: string,
  seq: number,
  minute: number,
  text: string,
  extra?: Partial<{
    textFormat: string;
    threadRootId: string | null;
    deletedAt: Date | null;
    obliterated: boolean;
    attachments: Array<{ name: string; kind: string; transcriptText: string | null }>;
  }>,
) {
  const createdAt = new Date(Date.UTC(2026, 11, 6, 10, 0, 0) + minute * 60_000);
  return {
    id,
    conversationId: CONV_ID,
    seq: BigInt(seq),
    authorId: USER_1,
    text,
    textFormat: 'plain',
    threadRootId: null,
    createdAt,
    editedAt: null,
    deletedAt: null,
    obliterated: false,
    attachments: [],
    ...extra,
  };
}

describe('ChatEpisodeReaderProvider (#1269)', () => {
  /** Собирает провайдер с управляемыми моками Prisma и портов. */
  function setup(opts?: {
    conversation?: {
      type: string;
      title: string | null;
      taskId: string | null;
      letterId: string | null;
      projectId?: string | null;
    } | null;
    confidentialTasks?: string[];
    deniedLetters?: string[];
    deletedLetters?: string[];
    projectVisibilities?: Record<string, 'open' | 'secret'>;
  }) {
    const prisma = {
      conversation: {
        findUnique: vi.fn(async () =>
          opts?.conversation === undefined
            ? { type: 'group', title: 'Отдел ГИП', taskId: null, letterId: null }
            : opts.conversation,
        ),
      },
      message: {
        findUnique: vi.fn(async () => null),
        findFirst: vi.fn(async () => null),
        findMany: vi.fn(async () => []),
      },
      $queryRaw: vi.fn(async () => []),
    };
    const users = {
      findRefs: vi.fn(async () => [{ id: USER_1, displayName: 'Иванов Иван' }]),
    };
    const taskChat = {
      confidentialTaskIds: vi.fn(async () => new Set(opts?.confidentialTasks ?? [])),
      deletedTaskIds: vi.fn(async () => new Set<string>()),
    };
    const letterChat = {
      textDeniedLetterIds: vi.fn(async () => new Set(opts?.deniedLetters ?? [])),
      deletedLetterIds: vi.fn(async () => new Set(opts?.deletedLetters ?? [])),
    };
    const projects = opts?.projectVisibilities
      ? {
          knowledgeStates: vi.fn(async (ids: readonly string[]) => {
            const map = new Map<string, { visibility: 'open' | 'secret'; status: string }>();
            for (const id of ids) {
              const vis = opts.projectVisibilities?.[id];
              if (vis) map.set(id, { visibility: vis, status: 'active' });
            }
            return map;
          }),
        }
      : undefined;
    const provider = new ChatEpisodeReaderProvider(
      prisma as never,
      users as never,
      taskChat as never,
      letterChat as never,
      projects as never,
    );
    return { provider, prisma };
  }

  it('resolveMessageTargets различает ответ треда, корень с ответами и статус confidential', async () => {
    const { provider, prisma } = setup();
    prisma.message.findUnique.mockResolvedValueOnce({
      conversationId: CONV_ID,
      threadRootId: 'root-1',
    } as never);
    expect(await provider.resolveMessageTargets('reply-1')).toEqual({
      conversationId: CONV_ID,
      threadRootId: 'root-1',
      hasThreadReplies: false,
      confidential: false,
    });

    prisma.message.findUnique.mockResolvedValueOnce({
      conversationId: CONV_ID,
      threadRootId: null,
    } as never);
    prisma.message.findFirst.mockResolvedValueOnce({ id: 'reply-1' } as never);
    expect(await provider.resolveMessageTargets('root-1')).toEqual({
      conversationId: CONV_ID,
      threadRootId: null,
      hasThreadReplies: true,
      confidential: false,
    });
  });

  it('loadMainWindowScope фильтрует стикеры/voice.ogg ДО разрывов и чистит mention-токены', async () => {
    const { provider, prisma } = setup();
    const pivot = rawMsg('m-pivot', 5, 10, '');
    prisma.message.findUnique.mockResolvedValueOnce({
      conversationId: CONV_ID,
      threadRootId: null,
      seq: pivot.seq,
      createdAt: pivot.createdAt,
    } as never);
    // Прямая выборка всего UTC-часа в хронологическом порядке (`ASC`).
    prisma.message.findMany.mockResolvedValueOnce([
      rawMsg('m-left-far', 3, -20, 'Далёкое старое сообщение'),
      rawMsg(
        'm-left-near',
        4,
        2,
        '@[Петров П.](user:550e8400-e29b-41d4-a716-446655440000) посмотри смету',
        { attachments: [{ name: 'voice.ogg', kind: 'voice', transcriptText: null }] },
      ),
      rawMsg('m-sticker', 6, 15, '', {
        attachments: [{ name: 'st.webp', kind: 'sticker', transcriptText: null }],
      }),
      rawMsg('m-right-near', 7, 18, '**Правое** {c:red}сообщение{/c} рядом', {
        textFormat: 'markdown',
      }),
      rawMsg('m-right-far', 8, 45, 'Далёкое сообщение позже'),
    ] as never);

    const snap = await provider.loadMainWindowScope(CONV_ID, {
      pivotMessageId: 'm-pivot',
      gapMs: GAP_MS,
    });
    expect(snap.truncated).toBe(false);
    expect(snap.messages.map((m) => m.id)).toEqual(['m-left-near', 'm-right-near']);
    // Mention-токен и markdown-разметка (#720) очищены, а `voice.ogg` не попал в `attachmentNames`.
    expect(snap.messages[0]!.primaryText).toBe('Петров П. посмотри смету');
    expect(snap.messages[0]!.attachmentNames).toEqual([]);
    expect(snap.messages[1]!.primaryText).toBe('Правое сообщение рядом');
  });

  it('ADR-0050 fail-closed: letterId/taskId === null и конфиденциальные беседы блокируются без чтения сообщений', async () => {
    const brokenLetter = setup({
      conversation: { type: 'letter', title: '', taskId: null, letterId: null },
    });
    expect((await brokenLetter.provider.loadConversationMeta(CONV_ID)).confidential).toBe(true);

    const brokenTask = setup({
      conversation: { type: 'task', title: '   ', taskId: null, letterId: null },
    });
    expect((await brokenTask.provider.loadConversationMeta(CONV_ID)).confidential).toBe(true);

    const taskCase = setup({
      conversation: { type: 'task', title: null, taskId: 'task-sec', letterId: null },
      confidentialTasks: ['task-sec'],
    });
    const taskSnap = await taskCase.provider.loadMainWindowScope(CONV_ID, { gapMs: GAP_MS });
    expect(taskSnap.confidential).toBe(true);
    expect(taskCase.prisma.message.findMany).not.toHaveBeenCalled();

    const letterCase = setup({
      conversation: { type: 'letter', title: null, taskId: null, letterId: 'let-del' },
      deletedLetters: ['let-del'],
    });
    expect((await letterCase.provider.loadThreadScope(CONV_ID, 'root-1')).deleted).toBe(true);
  });

  it('loadMainMessagesByIds, loadMainFeedBatch и listThreadRootIds (нативный DISTINCT SQL) работают согласованно', async () => {
    const { provider, prisma } = setup();
    prisma.message.findMany
      .mockResolvedValueOnce([rawMsg('m1', 1, 0, 'Актуальное сообщение')] as never)
      .mockResolvedValueOnce([
        rawMsg('m1', 1, 0, 'Первое сообщение'),
        rawMsg('m2', 2, 1, 'Второе сообщение'),
      ] as never);
    prisma.$queryRaw.mockResolvedValueOnce([{ thread_root_id: 'm1' }] as never);

    expect((await provider.loadMainMessagesByIds(CONV_ID, ['m1'])).map((m) => m.id)).toEqual([
      'm1',
    ]);
    const batch = await provider.loadMainFeedBatch(CONV_ID, null, 2);
    expect(batch.messages.map((m) => m.id)).toEqual(['m1', 'm2']);
    expect(batch.nextAfterSeq).toBe(2);
    expect(await provider.listThreadRootIds(CONV_ID, null, 50)).toEqual(['m1']);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('loadMainWindowScope без pivot догружает хвост до разрыва и fallback-ит при отсутствующем pivot', async () => {
    const { provider, prisma } = setup();
    // Кейс 1: хвост ≤ 120 сообщений целиком (hasMoreLeft = false).
    prisma.message.findMany.mockResolvedValueOnce([
      rawMsg('m2', 2, 5, 'Второе сообщение хвоста'),
      rawMsg('m1', 1, 0, 'Первое сообщение хвоста'),
    ] as never);
    const shortTail = await provider.loadMainWindowScope(CONV_ID, { gapMs: GAP_MS });
    expect(shortTail.truncated).toBe(false);
    expect(shortTail.messages.map((m) => m.id)).toEqual(['m1', 'm2']);

    // Кейс 2: 121 сообщение с разрывом — левый обрезанный префикс отбрасывается.
    const denseDesc = Array.from({ length: 121 }, (_, idx) => {
      const rev = 120 - idx;
      // Первые 20 (rev 0..19) в 09:00, остальные (rev 20..120) в 10:00 → чёткий разрыв!
      const minute = rev < 20 ? -60 + rev * 0.2 : (rev - 20) * 0.2;
      return rawMsg(`m-${rev}`, rev + 1, minute, `Сообщение ${rev}`);
    });
    prisma.message.findMany.mockResolvedValueOnce(denseDesc as never);
    const trimmedTail = await provider.loadMainWindowScope(CONV_ID, { gapMs: GAP_MS });
    expect(trimmedTail.truncated).toBe(false);
    expect(trimmedTail.messages[0]?.id).toBe('m-20');

    // Кейс 3: отсутствующий pivot падает в fallback к хвосту и включает pivotMessageId в coveredMessageIds.
    prisma.message.findUnique.mockResolvedValueOnce(null);
    prisma.message.findMany.mockResolvedValueOnce([rawMsg('m9', 9, 0, 'Свежий хвост')] as never);
    const missingPivot = await provider.loadMainWindowScope(CONV_ID, {
      pivotMessageId: 'deleted-pivot',
      gapMs: GAP_MS,
    });
    expect(missingPivot.coveredMessageIds).toContain('deleted-pivot');
    expect(missingPivot.messages.map((m) => m.id)).toEqual(['m9']);
  });

  it('неизвестный conv.type блокируется fail-closed, а марафон > 600/час выбирает 10-мин UTC-подбакет вокруг pivot (#1269)', async () => {
    const unknownType = setup({
      conversation: { type: 'secret_vault', title: 'Секрет', taskId: null, letterId: null },
    });
    expect((await unknownType.provider.loadConversationMeta(CONV_ID)).confidential).toBe(true);

    // Марафон > 600 сообщений в одном UTC-часе: `fetchPivotWindowSelection` запрашивает 10-мин подбакет вокруг pivot.
    const { provider, prisma } = setup();
    const pivot = rawMsg('m-pivot-dense', 350, 25, 'Ключевое сообщение внутри марафона');
    prisma.message.findUnique.mockResolvedValueOnce({
      conversationId: CONV_ID,
      threadRootId: null,
      seq: pivot.seq,
      createdAt: pivot.createdAt,
    } as never);
    // 1-й вызов (весь UTC-час): 601 строка → проверка до 601 в обе стороны без пауз → 10-мин подбакет.
    const overflowHour = Array.from({ length: 601 }, (_, i) =>
      rawMsg(`m-h-${i}`, i + 1, Math.floor(i / 12), `Строка ${i}`),
    );
    const denseLeft = Array.from({ length: 601 }, (_, i) =>
      rawMsg(`m-dl-${i}`, 650 - i, 25 - i * 0.02, `Левая строка ${i}`),
    );
    const denseRight = Array.from({ length: 601 }, (_, i) =>
      rawMsg(`m-dr-${i}`, 651 + i, 25 + (i + 1) * 0.02, `Правая строка ${i}`),
    );
    // 4-й вызов (10-мин подбакет 10:20..10:30): содержит `pivot` и соседа.
    const subBucketRows = [
      rawMsg('m-sub-1', 349, 24, 'Сосед слева в том же 10-мин подбакете'),
      pivot,
      rawMsg('m-sub-2', 351, 26, 'Сосед справа в том же 10-мин подбакете'),
    ];
    prisma.message.findMany
      .mockResolvedValueOnce(overflowHour as never)
      .mockResolvedValueOnce(denseLeft as never)
      .mockResolvedValueOnce(denseRight as never)
      .mockResolvedValueOnce(subBucketRows as never);

    const snap = await provider.loadMainWindowScope(CONV_ID, {
      pivotMessageId: pivot.id,
      gapMs: GAP_MS,
    });
    expect(snap.truncated).toBe(true);
    expect(snap.messages.map((m) => m.id)).toEqual(['m-sub-1', pivot.id, 'm-sub-2']);
    expect(snap.coveredMessageIds).toContain(pivot.id);
  });

  it('хвост догружает предыдущий эпизод при смене UTC-часа внутри 30 мин, а длинный тред (>400) поддерживает pivot корня (#1269)', async () => {
    const { provider, prisma } = setup();
    // 131 сообщение: M1..M130 в 10:00..10:59:50, M131 в 11:00:05 → первый take=120 видит границу 10:59→11:00 (дельта 15 с ≤ 30 мин)
    // и расширяет выборку до 360, захватывая весь предыдущий эпизод M1..M130 без потери свежих реплик.
    const all131Desc = Array.from({ length: 131 }, (_, idx) => {
      const n = 131 - idx;
      const minute = n === 131 ? 60.1 : 59.8 - (130 - n) * 0.2;
      return rawMsg(`m-${n}`, n, minute, `Реплика ${n}`);
    });
    prisma.message.findMany
      .mockResolvedValueOnce(all131Desc.slice(0, 121) as never)
      .mockResolvedValueOnce(all131Desc as never);

    const expanded = await provider.loadMainWindowScope(CONV_ID, { gapMs: GAP_MS });
    expect(expanded.truncated).toBe(false);
    expect(expanded.messages).toHaveLength(131);
    expect(expanded.messages[0]?.id).toBe('m-1');
    expect(expanded.messages[130]?.id).toBe('m-131');

    // Длинный тред (>400 ответов) при правке корня (`pivotMessageId === threadRootId`) пересобирает 0-й эпизод с `isThreadHead: true`.
    const rootId = 'root-long';
    const rootRow = rawMsg(rootId, 1, 0, 'Обновлённый корень длинного треда');
    const tail401 = Array.from({ length: 401 }, (_, i) =>
      rawMsg(`r-${500 - i}`, 500 - i, 120 - i * 0.1, `Ответ ${500 - i}`, { threadRootId: rootId }),
    );
    const headRows = [
      rawMsg('r-1', 2, 1, 'Первый ответ треда', { threadRootId: rootId }),
      rawMsg('r-2', 3, 2, 'Второй ответ треда', { threadRootId: rootId }),
      rawMsg('r-3', 4, 30, 'Следующий эпизод треда после паузы', { threadRootId: rootId }),
    ];
    prisma.message.findUnique.mockResolvedValueOnce(rootRow as never);
    prisma.message.findMany
      .mockResolvedValueOnce(tail401 as never)
      .mockResolvedValueOnce(headRows as never);

    const headSnap = await provider.loadThreadScope(CONV_ID, rootId, { pivotMessageId: rootId });
    expect(headSnap.truncated).toBe(true);
    expect(headSnap.isThreadHead).toBe(true);
    expect(headSnap.threadRootMessage?.id).toBe(rootId);
    expect(headSnap.messages.map((m) => m.id)).toEqual(['r-1', 'r-2']);
  });
});
