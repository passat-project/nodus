import { describe, expect, it, vi } from 'vitest';
import { CHAT_EVENTS, ErrorCode } from '@nodus/contracts';

import { ConversationDeleteService } from './conversation-delete.service.js';
import type { ConversationDeletionSnapshot } from './conversations-write.repository.js';

const ADMIN = '00000000-0000-4000-8000-000000000001';
const PEER = '00000000-0000-4000-8000-000000000002';
const CONV = '00000000-0000-4000-8000-000000000099';
const FILE_ORPHAN = '00000000-0000-4000-8000-0000000000f1';
const FILE_SHARED = '00000000-0000-4000-8000-0000000000f2';
const ENTITY = '00000000-0000-4000-8000-0000000000e1';
const TX = Symbol('tx');

function makeSnapshot(
  overrides: Partial<ConversationDeletionSnapshot> = {},
): ConversationDeletionSnapshot {
  return {
    id: CONV,
    type: 'direct',
    title: null,
    projectId: null,
    systemKey: null,
    userMin: ADMIN,
    userMax: PEER,
    avatarFileId: null,
    memberIds: [ADMIN, PEER],
    fileIds: [FILE_ORPHAN, FILE_SHARED],
    backlinkTargets: [{ entityKind: 'task', entityId: ENTITY }],
    ...overrides,
  };
}

function makeService() {
  const repo = {
    findMembership: vi.fn(async () => ({ userId: ADMIN, role: 'member' })),
  };
  const writer = {
    lockConversation: vi.fn(async () => undefined),
    collectDeletionSnapshot: vi.fn(async () => makeSnapshot()),
    deleteConversationCascade: vi.fn(async () => true),
  };
  const txRunner = {
    run: vi.fn(async <T>(fn: (tx: typeof TX) => Promise<T>) => fn(TX)),
  };
  const eventBus = { emit: vi.fn(async () => undefined) };
  const audit = { append: vi.fn(async () => undefined) };
  const attachmentsRepo = {
    findUnusedFileIds: vi.fn(async (ids: readonly string[]) => [...ids]),
  };
  const storage = {
    trash: vi.fn(async () => undefined),
    trashAvatar: vi.fn(async () => undefined),
  };
  const usageRegistry = {
    inspectFileIds: vi.fn(async () => new Map([[FILE_SHARED, [{ module: 'tasks' }]]])),
  };
  const service = new ConversationDeleteService(
    repo as never,
    writer as never,
    txRunner as never,
    eventBus as never,
    audit as never,
    attachmentsRepo as never,
    storage as never,
    usageRegistry as never,
  );
  return { service, repo, writer, eventBus, audit, attachmentsRepo, storage, usageRegistry };
}

describe('ConversationDeleteService (#1688)', () => {
  it('удаляет direct-чат (не заметки), эмитит CONVERSATION_DELETED и BACKLINKS_CHANGED, чистит только безопасные файлы', async () => {
    const s = makeService();
    await s.service.deleteByAdmin(ADMIN, CONV);

    expect(s.writer.lockConversation).toHaveBeenCalledWith(CONV, TX);
    expect(s.writer.deleteConversationCascade).toHaveBeenCalledWith(CONV, TX);
    expect(s.eventBus.emit).toHaveBeenCalledWith(
      TX,
      CHAT_EVENTS.CONVERSATION_DELETED,
      { conversationId: CONV, type: 'direct', memberIds: [ADMIN, PEER], actorId: ADMIN },
      { actorId: ADMIN, aggregateType: 'conversation', aggregateId: CONV },
    );
    expect(s.eventBus.emit).toHaveBeenCalledWith(
      TX,
      CHAT_EVENTS.BACKLINKS_CHANGED,
      {
        conversationId: CONV,
        memberIds: [ADMIN, PEER],
        targets: [{ entityKind: 'task', entityId: ENTITY }],
      },
      { actorId: ADMIN, aggregateType: 'conversation', aggregateId: CONV },
    );
    expect(s.audit.append).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: ADMIN,
        action: 'chat.conversation_admin_delete_meta',
        entityId: CONV,
      }),
    );
    expect(s.storage.trash).toHaveBeenCalledWith(
      [FILE_ORPHAN],
      expect.objectContaining({
        deletedBy: ADMIN,
        reason: 'chat_conversation_deleted',
        beforeMutate: expect.any(Function),
      }),
    );
  });

  it('разрешает удаление group и ручного project_channel (projectId = null)', async () => {
    const s = makeService();
    const avatarId = '00000000-0000-4000-8000-0000000000a1';
    s.writer.collectDeletionSnapshot.mockResolvedValueOnce(
      makeSnapshot({
        type: 'group',
        title: 'Бот уведомлений',
        avatarFileId: avatarId,
        backlinkTargets: [],
      }),
    );
    await s.service.deleteByAdmin(ADMIN, CONV);
    expect(s.writer.deleteConversationCascade).toHaveBeenCalledTimes(1);
    expect(s.storage.trashAvatar).toHaveBeenCalledWith(avatarId, ADMIN);

    s.writer.collectDeletionSnapshot.mockResolvedValueOnce(
      makeSnapshot({ type: 'project_channel', projectId: null, backlinkTargets: [] }),
    );
    await s.service.deleteByAdmin(ADMIN, CONV);
    expect(s.writer.deleteConversationCascade).toHaveBeenCalledTimes(2);
  });

  it('запрещает удаление системных чатов, сущностных бесед, каналов с проектом и личных «Заметок»', async () => {
    const s = makeService();
    const forbiddenCases: Array<Partial<ConversationDeletionSnapshot>> = [
      { type: 'group', systemKey: 'company_general' },
      { type: 'project_channel', projectId: null, systemKey: 'company_news' },
      { type: 'project_channel', projectId: '00000000-0000-4000-8000-0000000000p1' },
      { type: 'task' },
      { type: 'letter' },
      { type: 'project_chat' },
      { type: 'project_node' },
      { type: 'direct', memberIds: [ADMIN] },
      { type: 'direct', userMin: ADMIN, userMax: ADMIN, memberIds: [ADMIN, PEER] },
    ];
    for (const override of forbiddenCases) {
      s.writer.collectDeletionSnapshot.mockResolvedValueOnce(makeSnapshot(override));
      await expect(s.service.deleteByAdmin(ADMIN, CONV)).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_FAILED,
      });
    }
    expect(s.writer.deleteConversationCascade).not.toHaveBeenCalled();
    expect(s.eventBus.emit).not.toHaveBeenCalled();
  });

  it('возвращает NOT_FOUND, если администратор не участник беседы', async () => {
    const s = makeService();
    s.repo.findMembership.mockResolvedValueOnce(null as never);
    await expect(s.service.deleteByAdmin(ADMIN, CONV)).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
    expect(s.writer.deleteConversationCascade).not.toHaveBeenCalled();
  });

  it('сбой storage.trash после коммита не валит уже выполненное удаление', async () => {
    const s = makeService();
    s.storage.trash.mockRejectedValueOnce(new Error('silo down'));
    await expect(s.service.deleteByAdmin(ADMIN, CONV)).resolves.toBeUndefined();
    expect(s.writer.deleteConversationCascade).toHaveBeenCalledTimes(1);
  });
});
