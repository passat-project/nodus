import { describe, expect, it } from 'vitest';

import type {
  ChatEpisodeMessage,
  ChatEpisodeScopeSnapshot,
} from '../../chat/chat-episode-reader.port.js';
import {
  buildChatEpisodeChunks,
  CHAT_EPISODE_GAP_MS,
  CHAT_EPISODE_MIN_CHARS,
  splitMessagesIntoEpisodes,
} from './chat-episode-chunker.js';
import { CHUNK_SINGLE_MAX_CHARS } from './search-chunker.js';

const CONV_ID = '11111111-1111-4111-8111-111111111111';
const USER_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

/** Создаёт тестовое сообщение чата с предсказуемыми полями. */
function makeMsg(
  id: string,
  seq: number,
  minuteOffset: number,
  primaryText: string,
  extra?: Partial<ChatEpisodeMessage>,
): ChatEpisodeMessage {
  const createdAt = new Date(Date.UTC(2026, 11, 6, 10, 0, 0) + minuteOffset * 60_000);
  return {
    id,
    conversationId: CONV_ID,
    seq,
    threadRootId: null,
    authorId: USER_A,
    authorName: 'Иванов И.',
    primaryText,
    attachmentNames: [],
    createdAt,
    updatedAt: createdAt,
    ...extra,
  };
}

/** Создаёт базовый снимок скоупа беседы. */
function makeScope(overrides: Partial<ChatEpisodeScopeSnapshot>): ChatEpisodeScopeSnapshot {
  return {
    conversationId: CONV_ID,
    threadRootId: null,
    conversationType: 'group',
    conversationLabel: 'Объект Корпус-3',
    confidential: false,
    deleted: false,
    threadRootMessage: null,
    messages: [],
    coveredMessageIds: [],
    ...overrides,
  };
}

describe('chat-episode-chunker: эпизоды и треды чата (#1269)', () => {
  it('делит ленту на инвариантные эпизоды по паузе > 12 мин и смене 1-часового UTC-бакета', () => {
    const msgs = [
      makeMsg('00000000-0000-4000-8000-000000000001', 1, 0, 'Первое сообщение'),
      makeMsg('00000000-0000-4000-8000-000000000002', 2, 11, 'Второе через 11 минут'),
      makeMsg('00000000-0000-4000-8000-000000000003', 3, 25, 'Третье через 14 минут паузы'),
      makeMsg('00000000-0000-4000-8000-000000000004', 4, 30, 'Четвёртое через 5 минут'),
    ];
    const episodes = splitMessagesIntoEpisodes(msgs, { gapMs: CHAT_EPISODE_GAP_MS });
    expect(episodes).toHaveLength(2);
    expect(episodes[0]!.map((m) => m.seq)).toEqual([1, 2]);
    expect(episodes[1]!.map((m) => m.seq)).toEqual([3, 4]);

    // Детерминированная граница часового UTC-бакета: 10:55 и 11:02 (пауза 7 мин <= 12 мин) попадают в разные эпизоды!
    const hourCross = [
      makeMsg('00000000-0000-4000-8000-000000000101', 1, 50, 'В конце часа 10:50'),
      makeMsg('00000000-0000-4000-8000-000000000102', 2, 55, 'Ещё в 10:55'),
      makeMsg('00000000-0000-4000-8000-000000000103', 3, 62, 'Уже в новом UTC-часе 11:02'),
    ];
    const hourEpisodes = splitMessagesIntoEpisodes(hourCross);
    expect(hourEpisodes).toHaveLength(2);
    expect(hourEpisodes[0]!.map((m) => m.seq)).toEqual([1, 2]);
    expect(hourEpisodes[1]!.map((m) => m.seq)).toEqual([3]);
  });

  it('отбрасывает шум < 60 знаков (включая пробелы/переносы), но объединяет диалог >= 60 знаков', () => {
    const noiseScope = makeScope({
      messages: [
        makeMsg('00000000-0000-4000-8000-000000000011', 1, 0, `Ок${'\n'.repeat(80)}да`),
        makeMsg('00000000-0000-4000-8000-000000000012', 2, 1, 'Принял', {
          authorId: USER_B,
          authorName: 'Петров П.',
          attachmentNames: ['ОченьДлинноеИмяФайлаКотороеНеУчитываетсяВПорогеШума.pdf'],
        }),
      ],
    });
    expect(buildChatEpisodeChunks(noiseScope)).toEqual([]);

    const dialogMsgs = [
      makeMsg('00000000-0000-4000-8000-000000000021', 1, 0, 'По насосу решили?'),
      makeMsg('00000000-0000-4000-8000-000000000022', 2, 1, 'Да, берем Grundfos', {
        authorId: USER_B,
        authorName: 'Петров П.',
      }),
      makeMsg('00000000-0000-4000-8000-000000000023', 3, 2, 'Срок поставки какой?'),
      makeMsg(
        '00000000-0000-4000-8000-000000000024',
        4,
        3,
        'Сказали до пятницы привезут на объект',
        {
          authorId: USER_B,
          authorName: 'Петров П.',
          attachmentNames: ['Счёт.pdf'],
        },
      ),
    ];
    expect(dialogMsgs.reduce((s, m) => s + m.primaryText.length, 0)).toBeGreaterThanOrEqual(
      CHAT_EPISODE_MIN_CHARS,
    );

    const chunks = buildChatEpisodeChunks(makeScope({ messages: dialogMsgs }));
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.sourceId).toBe(dialogMsgs[0]!.id);
    expect(chunks[0]!.conversationId).toBe(CONV_ID);
    expect(chunks[0]!.threadRootId).toBeNull();
    expect(chunks[0]!.contextPrefix).toBe('[Чат · Объект Корпус-3]');
    expect(chunks[0]!.clusterMessageIds).toEqual(dialogMsgs.map((m) => m.id));
  });

  it('нарезает длинный эпизод на скользящие окна <= CHUNK_SINGLE_MAX_CHARS с перекрытием по 1 реплике', () => {
    const msgs = Array.from({ length: 8 }, (_, i) =>
      makeMsg(
        `00000000-0000-4000-8000-00000000020${i}`,
        i + 1,
        i,
        `Сообщение ${i + 1}: ${'инженерный расчёт узла вентиляции '.repeat(5)}`,
      ),
    );
    const chunks = buildChatEpisodeChunks(makeScope({ messages: msgs }));
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    expect(chunks[0]!.sourceId).toBe(msgs[0]!.id);
    expect(chunks[1]!.sourceId).not.toBe(chunks[0]!.sourceId);
    const prevLast = chunks[0]!.clusterMessageIds![chunks[0]!.clusterMessageIds!.length - 1];
    expect(chunks[1]!.clusterMessageIds![0]).toBe(prevLast);
    for (const chunk of chunks) {
      expect(chunk.content.length).toBeLessThanOrEqual(CHUNK_SINGLE_MAX_CHARS);
    }
  });

  it('для треда исключает threadRootId из clusterMessageIds, даёт разным окнам свои якоря и сохраняет threadRootId в метаданных', () => {
    const rootId = '00000000-0000-4000-8000-000000000400';
    const root = makeMsg(rootId, 1, 0, 'Кто согласовал замену задвижки на магистрали №2?');
    const replies = Array.from({ length: 7 }, (_, i) =>
      makeMsg(
        `00000000-0000-4000-8000-00000000040${i + 1}`,
        i + 2,
        i + 1,
        `Ответ ${i + 1} в треде: ${'согласование узла задвижки и протокол испытаний '.repeat(4)}`,
        { threadRootId: rootId, authorId: USER_B, authorName: 'Петров П.' },
      ),
    );

    const chunks = buildChatEpisodeChunks(
      makeScope({
        threadRootId: rootId,
        threadRootMessage: root,
        messages: replies,
      }),
    );
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    // 0-е окно включает текст корня, но якорем идёт первый ответ и `rootId` НЕ попадает в `clusterMessageIds`.
    expect(chunks[0]!.sourceId).toBe(replies[0]!.id);
    expect(chunks[0]!.content).toContain('Кто согласовал замену задвижки');
    expect(chunks[0]!.threadRootId).toBe(rootId);
    expect(chunks[0]!.conversationId).toBe(CONV_ID);
    expect(chunks[0]!.clusterMessageIds).not.toContain(rootId);
    // Следующие окна треда имеют собственный якорь (не зажаты на `replies[0]`).
    expect(chunks[1]!.sourceId).not.toBe(replies[0]!.id);
    expect(chunks[1]!.clusterMessageIds).not.toContain(replies[0]!.id);
  });

  it('для конфиденциальной и удалённой беседы (ADR-0050) возвращает пустой массив', () => {
    const msg = makeMsg(
      '00000000-0000-4000-8000-000000000501',
      1,
      0,
      'Совершенно секретные условия тендера и финальная сметная стоимость контракта',
    );
    expect(buildChatEpisodeChunks(makeScope({ confidential: true, messages: [msg] }))).toEqual([]);
    expect(buildChatEpisodeChunks(makeScope({ deleted: true, messages: [msg] }))).toEqual([]);
  });

  it('длинный корень треда (1500 знаков) не порождает дублей, а короткий ответ «Ок» под постом отсекается (< 60)', () => {
    const rootId = '00000000-0000-4000-8000-000000000600';
    const hugeRoot = makeMsg(
      rootId,
      1,
      0,
      'Длинный инженерный пост с расчётом нагрузок. '.repeat(35),
    );
    const tinyReply = makeMsg('00000000-0000-4000-8000-000000000601', 2, 1, 'Ок, принял', {
      threadRootId: rootId,
    });
    // Порог 60 знаков считается строго по ответам — короткий «Ок, принял» не векторизуется за счёт корня!
    expect(
      buildChatEpisodeChunks(
        makeScope({ threadRootId: rootId, threadRootMessage: hugeRoot, messages: [tinyReply] }),
      ),
    ).toEqual([]);

    // С осмысленным ответом корень усекается до ≤ 240 знаков и приклеивается ТОЛЬКО к 0-му окну (ровно 1 чанк).
    const realReply = makeMsg(
      '00000000-0000-4000-8000-000000000602',
      3,
      2,
      'Подтверждаю расчёт нагрузок по оси Б: принимаем свайный фундамент с запасом 15%.',
      { threadRootId: rootId },
    );
    const chunks = buildChatEpisodeChunks(
      makeScope({ threadRootId: rootId, threadRootMessage: hugeRoot, messages: [realReply] }),
    );
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.sourceId).toBe(realReply.id);
    expect(chunks[0]!.clusterMessageIds).toEqual([realReply.id]);
    expect(chunks[0]!.content).toContain('Подтверждаю расчёт нагрузок');
    expect(chunks[0]!.content.length).toBeLessThan(400);

    // 0-е окно треда с длинным корнем (240 симв.) + плотными ответами строго укладывается в CHUNK_SINGLE_MAX_CHARS (850).
    const denseReplies = Array.from({ length: 10 }, (_, idx) =>
      makeMsg(
        `00000000-0000-4000-8000-00000000070${idx}`,
        idx + 10,
        idx + 5,
        `Подробный инженерный ответ №${idx + 1}: проверка монолитной плиты и расчёт армирования по оси В.`,
        { threadRootId: rootId },
      ),
    );
    const boundedThread = buildChatEpisodeChunks(
      makeScope({ threadRootId: rootId, threadRootMessage: hugeRoot, messages: denseReplies }),
    );
    expect(boundedThread.length).toBeGreaterThanOrEqual(2);
    expect(boundedThread[0]!.content.length).toBeLessThanOrEqual(CHUNK_SINGLE_MAX_CHARS);
    expect(boundedThread[0]!.hasRootContext).toBe(true);
    expect(boundedThread[1]!.hasRootContext).toBe(false);

    // При `truncated: true` (середина длинного треда > 400 ответов) `rootSnippet` НЕ клеится, а пауза > 12 мин делит ответы на инвариантные эпизоды.
    const spacedReplies = [
      makeMsg(
        '00000000-0000-4000-8000-000000000801',
        10,
        0,
        'Ранний эпизод обсуждения инженерной системы вентиляции и автоматики корпуса Б.',
        { threadRootId: rootId },
      ),
      makeMsg(
        '00000000-0000-4000-8000-000000000802',
        11,
        25,
        'Поздний эпизод через 25 минут после паузы: окончательное согласование узла.',
        { threadRootId: rootId },
      ),
    ];
    const truncatedThread = buildChatEpisodeChunks(
      makeScope({
        threadRootId: rootId,
        threadRootMessage: hugeRoot,
        messages: spacedReplies,
        truncated: true,
      }),
    );
    expect(truncatedThread).toHaveLength(2);
    expect(truncatedThread.every((c) => c.hasRootContext === false)).toBe(true);
    expect(truncatedThread[0]!.content).not.toContain('Длинный инженерный пост');

    // А при `truncated: true, isThreadHead: true` (правка корня длинного треда) 0-е окно сохраняет `rootSnippet` и `hasRootContext: true`.
    const headThread = buildChatEpisodeChunks(
      makeScope({
        threadRootId: rootId,
        threadRootMessage: hugeRoot,
        messages: [spacedReplies[0]!],
        truncated: true,
        isThreadHead: true,
      }),
    );
    expect(headThread[0]!.hasRootContext).toBe(true);
    expect(headThread[0]!.content).toContain('Длинный инженерный пост');

    // `splitBySubBucket` (10-мин) и `subBucketBeforeMs` (10-мин до границы часа + 60-мин после).
    const subBucketChunks = buildChatEpisodeChunks(
      makeScope({
        splitBySubBucket: true,
        messages: [
          makeMsg(
            '00000000-0000-4000-8000-000000000901',
            1,
            5,
            'Первое длинное сообщение в 10-минутном подбакете 10:00..10:10 по проекту АСУЭ.',
          ),
          makeMsg(
            '00000000-0000-4000-8000-000000000902',
            2,
            12,
            'Второе длинное сообщение в следующем 10-минутном подбакете 10:10..10:20 по проекту АСУЭ.',
          ),
        ],
      }),
    );
    expect(subBucketChunks).toHaveLength(2);
  });
});
