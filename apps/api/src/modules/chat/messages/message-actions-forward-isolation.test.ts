import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { AiPrivacyContext } from '../../../core/privacy/ai-privacy-context.js';
import { MessageActionsService } from './message-actions.service.js';
import { MessagesWriteRepository } from './messages-write.repository.js';

const ME = '00000000-0000-4000-8000-000000000001';
const ACTOR = { id: ME, permissions: [] as string[] };
const P_SECRET = '00000000-0000-4000-8000-000000000101';
const P_SECRET_2 = '00000000-0000-4000-8000-000000000102';
const CONV_OPEN = '00000000-0000-4000-8000-000000000201';
const CONV_SECRET = '00000000-0000-4000-8000-000000000202';
const CONV_SECRET_2 = '00000000-0000-4000-8000-000000000203';
const TASK_1 = '00000000-0000-4000-8000-000000000301';

/** Фабрика исходного сообщения пересылки для unit-тестов (#2006). */
const makeSrc = (id = 'm-src', text = 'hello') => ({
  id,
  conversationId: CONV_OPEN,
  authorId: 'a-1',
  threadRootId: null,
  text,
  textFormat: 'plain' as const,
  kind: 'message' as const,
});

/** Тело запроса пересылки из открытой беседы в секретную. */
const openToSecret = (ids = ['m-src']) => ({ sourceConversationId: CONV_OPEN, messageIds: ids });

/** Собирает `MessageActionsService` с управляемыми моками для тестов AI-контура и изоляции вложений (#2006). */
function setup(opts: {
  sourceAttachments?: {
    id: string;
    messageId: string;
    kind: string;
    fileId: string;
    thumbFileId?: string | null;
  }[];
  cloneFn?: (ids: readonly string[], ownerId: string) => Promise<Map<string, string>>;
  omitClone?: boolean;
  targetType?: 'project_chat' | 'task';
  targetTaskId?: string | null;
  targetTaskProjectId?: string | null;
  staleConvProjectId?: string | null;
  replay?: boolean;
  failInsert?: boolean;
  failCommit?: boolean;
}) {
  const sourceAtts = opts.sourceAttachments ?? [];
  const copyAttachments = vi.fn(async () => undefined);
  const remove = vi.fn(async () => undefined);
  const clone = opts.omitClone
    ? undefined
    : vi.fn(
        opts.cloneFn ??
          (async (ids: readonly string[]) => new Map(ids.map((id) => [id, `cloned-${id}`]))),
      );
  const messages = {
    findForwardSources: vi.fn(async () => [makeSrc()]),
    attachmentsFor: vi.fn(async (ids: string[]) => (ids.includes('m-src') ? sourceAtts : [])),
    findExistingByKeys: vi.fn(async () =>
      opts.replay
        ? [{ id: 'm-old', seq: 1n, clientMessageId: 'k-1:0', conversationId: CONV_SECRET }]
        : [],
    ),
    allocateSeqs: vi.fn(async () => 1n),
    insertMessage: vi.fn(async (draft: Record<string, unknown>) => {
      if (opts.failInsert) throw new Error('insert boom');
      return { ...draft, seq: 1n };
    }),
    copyAttachments,
    touchLastMessageAt: vi.fn(async () => undefined),
  };

  const convMeta = (id: string) => {
    const base = {
      id,
      systemKey: null,
      letterId: null,
      nodeId: null,
      entityClosed: false,
    };
    if (id === CONV_OPEN) {
      return { ...base, type: 'direct', permissions: {}, projectId: null, taskId: null };
    }
    const isTask = opts.targetType === 'task' && id === CONV_SECRET;
    return {
      ...base,
      type: isTask ? 'task' : 'project_chat',
      permissions: { post: 'member' },
      projectId:
        id === CONV_SECRET && opts.staleConvProjectId !== undefined
          ? opts.staleConvProjectId
          : P_SECRET,
      taskId: isTask ? (opts.targetTaskId ?? TASK_1) : null,
    };
  };

  const conversations = {
    findMembership: vi.fn(async () => ({ role: 'owner' })),
    findTypeAndPermissions: vi.fn(async (id: string) => convMeta(id)),
    findTaskId: vi.fn(async (id: string) => convMeta(id).taskId),
    findLetterId: vi.fn(async () => null),
    listMembers: vi.fn(async () => []),
  };
  const projectReader = {
    knowledgeStates: vi.fn(async (ids: readonly string[]) => {
      const m = new Map<string, { status: string; visibility: 'open' | 'secret'; name: string }>();
      for (const id of ids) {
        if (id === P_SECRET || id === P_SECRET_2) {
          m.set(id, { status: 'active', visibility: 'secret', name: id });
        }
      }
      return m;
    }),
  };
  const taskChat = {
    canViewMany: vi.fn(async (ids: readonly string[]) => new Set(ids)),
    confidentialTaskIds: vi.fn(async () => new Set([TASK_1])),
    forwardPrivacyStates: vi.fn(
      async () =>
        new Map([
          [
            TASK_1,
            {
              projectId: opts.targetTaskProjectId ?? P_SECRET,
              confidential: false,
              deleted: false,
            },
          ],
        ]),
    ),
  };
  const eventBus = { emit: vi.fn(async () => undefined) };
  const service = new MessageActionsService(
    messages as never,
    messages as never,
    conversations as never,
    { clearSnoozedForUser: vi.fn(), revealHidden: vi.fn() } as never,
    { toFreshDto: vi.fn(async (row) => row) } as never,
    {
      run: async (fn: (tx: unknown) => Promise<unknown>) => {
        const res = await fn({ tag: 'tx' });
        if (opts.failCommit) throw new Error('commit failed');
        return res;
      },
    } as never,
    eventBus as never,
    { findRefs: vi.fn(async () => []), filterActiveUserIds: vi.fn(async () => []) } as never,
    { upsert: vi.fn() } as never,
    { applyForwardCopies: vi.fn(async () => undefined) } as never,
    { canView: vi.fn(async () => true), canPost: vi.fn(async () => true) } as never,
    undefined,
    taskChat as never,
    undefined,
    projectReader as never,
    undefined,
    { clone, remove } as never,
  );
  return { service, clone, remove, copyAttachments, projectReader, messages, eventBus };
}

describe('MessageActionsService.forward — AiPrivacyContext и изоляция вложений (#2006)', () => {
  it('в облачном контуре ИИ (AiPrivacyContext) возвращает 404 без оракула и без клонирования', async () => {
    const { service, clone } = setup({
      sourceAttachments: [{ id: 'a1', messageId: 'm-src', kind: 'file', fileId: 'f-1' }],
    });

    await expect(
      AiPrivacyContext.run(true, () =>
        service.forward(
          ACTOR,
          CONV_SECRET,
          { sourceConversationId: CONV_OPEN, messageIds: ['m-src'] },
          'ai-1',
        ),
      ),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });

    await expect(
      AiPrivacyContext.run(true, () =>
        service.forward(
          ACTOR,
          CONV_SECRET_2,
          { sourceConversationId: CONV_SECRET, messageIds: ['m-src'] },
          'ai-2',
        ),
      ),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });

    expect(clone).not.toHaveBeenCalled();
  });

  it('клонирует не-стикерные вложения при пересылке из открытой беседы в секретную и обнуляет transcript', async () => {
    const { service, clone, remove, copyAttachments } = setup({
      sourceAttachments: [
        { id: 'a1', messageId: 'm-src', kind: 'image', fileId: 'f-img', thumbFileId: 'f-thumb' },
        { id: 'a2', messageId: 'm-src', kind: 'sticker', fileId: 'f-sticker' },
      ],
    });

    await service.forward(
      ACTOR,
      CONV_SECRET,
      { sourceConversationId: CONV_OPEN, messageIds: ['m-src'] },
      'iso-1',
    );

    expect(clone).toHaveBeenCalledWith(['f-img', 'f-thumb'], ME);
    expect(copyAttachments).toHaveBeenCalledWith(
      'm-src',
      expect.any(String),
      { tag: 'tx' },
      expect.objectContaining({
        ownerId: ME,
        isolate: true,
        stripTranscript: true,
        fileIdMap: new Map([
          ['f-img', 'cloned-f-img'],
          ['f-thumb', 'cloned-f-thumb'],
        ]),
      }),
    );
    expect(remove).not.toHaveBeenCalled();
  });

  it('не клонирует вложения при pre-tx replay, чистит клоны при сбое/частичном удалении и работает fail-closed без clone', async () => {
    const oneFile = [{ id: 'a1', messageId: 'm-src', kind: 'file', fileId: 'f-1' }];
    const replayed = setup({ sourceAttachments: oneFile, replay: true });
    await replayed.service.forward(ACTOR, CONV_SECRET, openToSecret(), 'k-1');
    expect(replayed.clone).not.toHaveBeenCalled();
    expect(replayed.remove).not.toHaveBeenCalled();

    const failedCommit = setup({ sourceAttachments: oneFile, failCommit: true });
    await expect(
      failedCommit.service.forward(ACTOR, CONV_SECRET, openToSecret(), 'commit-fail'),
    ).rejects.toThrow('commit failed');
    expect(failedCommit.remove).toHaveBeenCalledWith(['cloned-f-1']);

    const failed = setup({ sourceAttachments: oneFile, failInsert: true });
    await expect(
      failed.service.forward(ACTOR, CONV_SECRET, openToSecret(), 'fail-1'),
    ).rejects.toThrow('insert boom');
    expect(failed.remove).toHaveBeenCalledWith(['cloned-f-1']);

    const noClone = setup({ sourceAttachments: oneFile, omitClone: true });
    await expect(
      noClone.service.forward(ACTOR, CONV_SECRET, openToSecret(), 'no-clone'),
    ).rejects.toMatchObject({ code: ErrorCode.CHAT_CONFIDENTIAL_FORWARD_FORBIDDEN });

    // Частичное удаление сообщения пачки до tx: неиспользованный клон удаляется в finally.
    const twoAtts = [
      { id: 'a1', messageId: 'm-src', kind: 'file', fileId: 'f-kept' },
      { id: 'a2', messageId: 'm-vanished', kind: 'file', fileId: 'f-vanished' },
    ];
    const partial = setup({ sourceAttachments: twoAtts });
    partial.messages.findForwardSources
      .mockResolvedValueOnce([makeSrc('m-src', 'kept'), makeSrc('m-vanished', 'gone')])
      .mockResolvedValueOnce([makeSrc('m-src', 'kept')]);
    partial.messages.attachmentsFor.mockImplementation(async (ids: string[]) =>
      twoAtts.filter((a) => ids.includes(a.messageId)),
    );
    await partial.service.forward(
      ACTOR,
      CONV_SECRET,
      openToSecret(['m-src', 'm-vanished']),
      'partial-1',
    );
    expect(partial.remove).toHaveBeenCalledWith(['cloned-f-vanished']);
  });

  it('повторяет транзакцию при устаревшем conversations.project_id и захватывает FOR SHARE на обнаруженный проект', async () => {
    const { service, projectReader } = setup({
      targetType: 'task',
      targetTaskId: TASK_1,
      staleConvProjectId: null,
      targetTaskProjectId: P_SECRET,
    });

    await service.forward(
      ACTOR,
      CONV_SECRET,
      { sourceConversationId: CONV_SECRET_2, messageIds: ['m-src'] },
      'retry-1',
    );

    expect(projectReader.knowledgeStates).toHaveBeenCalledWith(
      [P_SECRET],
      { tag: 'tx' },
      { lockForShare: true },
    );
  });

  it('MessagesWriteRepository.copyAttachments подставляет клонированные fileId в строгом режиме isolate и обнуляет transcript', async () => {
    const executeRaw = vi.fn(async () => 1);
    const repo = new MessagesWriteRepository({} as never);
    const tx = { $executeRaw: executeRaw } as never;

    await repo.copyAttachments('m-src', 'm-dst', tx, { isolate: true, stripTranscript: true });
    await repo.copyAttachments('m-src', 'm-dst', tx, {
      fileIdMap: new Map([['f-1', 'f-cloned']]),
      ownerId: ME,
      isolate: true,
      stripTranscript: true,
    });
    expect(executeRaw).toHaveBeenCalledTimes(2);
  });
});
