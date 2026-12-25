import { describe, expect, it, vi } from 'vitest';
import { CHAT_EVENTS, ErrorCode, Permission } from '@nodus/contracts';

import { ConversationDeleteService } from './conversation-delete.service.js';
import type { ConversationDeletionSnapshot } from './conversations-write.repository.js';

const ACTOR_ID = '00000000-0000-4000-8000-000000000001';
const PEER_ID = '00000000-0000-4000-8000-000000000002';
const CONV = '00000000-0000-4000-8000-000000000099';
const FILE_ORPHAN = '00000000-0000-4000-8000-0000000000f1';
const FILE_SHARED = '00000000-0000-4000-8000-0000000000f2';
const ENTITY = '00000000-0000-4000-8000-0000000000e1';
const TX = Symbol('tx');

const ADMIN_ACTOR = { id: ACTOR_ID, permissions: [Permission.CORE_ADMIN] };
const OWNER_ACTOR = { id: ACTOR_ID, permissions: [] as string[] };
const NO_PERM_ACTOR = { id: ACTOR_ID, permissions: [] as string[] };

function makeSnapshot(
  overrides: Partial<ConversationDeletionSnapshot> = {},
): ConversationDeletionSnapshot {
  return {
    id: CONV,
    type: 'direct',
    title: null,
    projectId: null,
    systemKey: null,
    userMin: ACTOR_ID,
    userMax: PEER_ID,
    avatarFileId: null,
    memberIds: [ACTOR_ID, PEER_ID],
    fileIds: [FILE_ORPHAN, FILE_SHARED],
    backlinkTargets: [{ entityKind: 'task', entityId: ENTITY }],
    ...overrides,
  };
}

function makeService(membershipRole: string | null = 'member') {
  const repo = {
    findMembership: vi.fn(async () =>
      membershipRole === null ? null : { userId: ACTOR_ID, role: membershipRole },
    ),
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

describe('ConversationDeleteService (#1688, #1876)', () => {
  it('администратор удаляет direct-чат (не заметки), эмитит события, чистит только безопасные файлы и пишет мета-аудит', async () => {
    const s = makeService();
    await s.service.delete(ADMIN_ACTOR, CONV);

    expect(s.writer.lockConversation).toHaveBeenCalledWith(CONV, TX);
    expect(s.writer.deleteConversationCascade).toHaveBeenCalledWith(CONV, TX);
    expect(s.eventBus.emit).toHaveBeenCalledWith(
      TX,
      CHAT_EVENTS.CONVERSATION_DELETED,
      { conversationId: CONV, type: 'direct', memberIds: [ACTOR_ID, PEER_ID], actorId: ACTOR_ID },
      { actorId: ACTOR_ID, aggregateType: 'conversation', aggregateId: CONV },
    );
    expect(s.eventBus.emit).toHaveBeenCalledWith(
      TX,
      CHAT_EVENTS.BACKLINKS_CHANGED,
      {
        conversationId: CONV,
        memberIds: [ACTOR_ID, PEER_ID],
        targets: [{ entityKind: 'task', entityId: ENTITY }],
      },
      { actorId: ACTOR_ID, aggregateType: 'conversation', aggregateId: CONV },
    );
    expect(s.audit.append).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: ACTOR_ID,
        action: 'chat.conversation_delete_meta',
        entityId: CONV,
        details: expect.objectContaining({ deletedBy: 'admin' }),
      }),
    );
    expect(s.storage.trash).toHaveBeenCalledWith(
      [FILE_ORPHAN],
      expect.objectContaining({
        deletedBy: ACTOR_ID,
        reason: 'chat_conversation_deleted',
        beforeMutate: expect.any(Function),
      }),
    );
  });

  it('администратор может удалить group и ручной project_channel (projectId = null)', async () => {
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
    await s.service.delete(ADMIN_ACTOR, CONV);
    expect(s.writer.deleteConversationCascade).toHaveBeenCalledTimes(1);
    expect(s.storage.trashAvatar).toHaveBeenCalledWith(avatarId, ACTOR_ID);

    s.writer.collectDeletionSnapshot.mockResolvedValueOnce(
      makeSnapshot({ type: 'project_channel', projectId: null, backlinkTargets: [] }),
    );
    await s.service.delete(ADMIN_ACTOR, CONV);
    expect(s.writer.deleteConversationCascade).toHaveBeenCalledTimes(2);
  });

  it('администратору по-прежнему запрещены системные чаты, сущностные беседы, каналы с проектом и личные «Заметки»', async () => {
    const s = makeService();
    const forbiddenCases: Array<Partial<ConversationDeletionSnapshot>> = [
      { type: 'group', systemKey: 'company_general' },
      { type: 'project_channel', projectId: null, systemKey: 'company_news' },
      { type: 'project_channel', projectId: '00000000-0000-4000-8000-0000000000p1' },
      { type: 'task' },
      { type: 'letter' },
      { type: 'project_chat' },
      { type: 'project_node' },
      { type: 'direct', memberIds: [ACTOR_ID] },
      { type: 'direct', userMin: ACTOR_ID, userMax: ACTOR_ID, memberIds: [ACTOR_ID, PEER_ID] },
    ];
    for (const override of forbiddenCases) {
      s.writer.collectDeletionSnapshot.mockResolvedValueOnce(makeSnapshot(override));
      await expect(s.service.delete(ADMIN_ACTOR, CONV)).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_FAILED,
      });
    }
    expect(s.writer.deleteConversationCascade).not.toHaveBeenCalled();
    expect(s.eventBus.emit).not.toHaveBeenCalled();
  });

  it('владелец без core.admin удаляет обычную группу и ручной канал, мета-аудит помечает deletedBy=owner', async () => {
    const s = makeService('owner');
    s.writer.collectDeletionSnapshot.mockResolvedValueOnce(
      makeSnapshot({ type: 'group', title: 'Рабочий чат', backlinkTargets: [] }),
    );
    await s.service.delete(OWNER_ACTOR, CONV);
    expect(s.writer.deleteConversationCascade).toHaveBeenCalledTimes(1);
    expect(s.eventBus.emit).toHaveBeenCalledWith(
      TX,
      CHAT_EVENTS.CONVERSATION_DELETED,
      expect.objectContaining({ conversationId: CONV, type: 'group', actorId: ACTOR_ID }),
      expect.objectContaining({ actorId: ACTOR_ID }),
    );
    expect(s.audit.append).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: ACTOR_ID,
        action: 'chat.conversation_delete_meta',
        details: expect.objectContaining({ deletedBy: 'owner' }),
      }),
    );

    s.writer.collectDeletionSnapshot.mockResolvedValueOnce(
      makeSnapshot({
        type: 'project_channel',
        projectId: null,
        systemKey: null,
        backlinkTargets: [],
      }),
    );
    await s.service.delete(OWNER_ACTOR, CONV);
    expect(s.writer.deleteConversationCascade).toHaveBeenCalledTimes(2);
  });

  it('владелец не может удалить direct/заметки, системные и проектные беседы, задачи и письма', async () => {
    const s = makeService('owner');
    const forbiddenCases: Array<[string, Partial<ConversationDeletionSnapshot>, string]> = [
      ['direct', { type: 'direct' }, ErrorCode.FORBIDDEN],
      [
        'notes',
        { type: 'direct', memberIds: [ACTOR_ID], userMin: ACTOR_ID, userMax: ACTOR_ID },
        ErrorCode.FORBIDDEN,
      ],
      [
        'system group',
        { type: 'group', systemKey: 'company_general' },
        ErrorCode.VALIDATION_FAILED,
      ],
      [
        'system channel',
        { type: 'project_channel', projectId: null, systemKey: 'company_news' },
        ErrorCode.VALIDATION_FAILED,
      ],
      [
        'project channel',
        { type: 'project_channel', projectId: '00000000-0000-4000-8000-0000000000p1' },
        ErrorCode.VALIDATION_FAILED,
      ],
      ['task', { type: 'task' }, ErrorCode.FORBIDDEN],
      ['letter', { type: 'letter' }, ErrorCode.FORBIDDEN],
      ['project_chat', { type: 'project_chat' }, ErrorCode.FORBIDDEN],
      ['project_node', { type: 'project_node' }, ErrorCode.FORBIDDEN],
    ];
    for (const [name, override, code] of forbiddenCases) {
      s.writer.collectDeletionSnapshot.mockResolvedValueOnce(makeSnapshot(override));
      await expect(s.service.delete(OWNER_ACTOR, CONV), name).rejects.toMatchObject({ code });
    }
    expect(s.writer.deleteConversationCascade).not.toHaveBeenCalled();
    expect(s.eventBus.emit).not.toHaveBeenCalled();
    expect(s.audit.append).not.toHaveBeenCalled();
  });

  it('участник без прав (member или модератор беседы) получает 403 без захвата блокировки и скана снимка', async () => {
    for (const role of ['member', 'admin']) {
      const s = makeService(role);
      await expect(s.service.delete(NO_PERM_ACTOR, CONV)).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
      });
      expect(s.writer.lockConversation).not.toHaveBeenCalled();
      expect(s.writer.collectDeletionSnapshot).not.toHaveBeenCalled();
      expect(s.writer.deleteConversationCascade).not.toHaveBeenCalled();
    }
  });

  it('TOCTOU: если роль владельца сняли между pre-check и lockConversation, получает 403 до скана снимка', async () => {
    const s = makeService('owner');
    s.repo.findMembership
      .mockResolvedValueOnce({ userId: ACTOR_ID, role: 'owner' })
      .mockResolvedValueOnce({ userId: ACTOR_ID, role: 'member' });
    await expect(s.service.delete(OWNER_ACTOR, CONV)).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });
    expect(s.writer.lockConversation).toHaveBeenCalledWith(CONV, TX);
    expect(s.writer.collectDeletionSnapshot).not.toHaveBeenCalled();
    expect(s.writer.deleteConversationCascade).not.toHaveBeenCalled();
  });

  it('возвращает NOT_FOUND неучастнику беседы без захвата блокировки (без права узнавать о существовании)', async () => {
    const s = makeService(null);
    await expect(s.service.delete(OWNER_ACTOR, CONV)).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
    expect(s.writer.lockConversation).not.toHaveBeenCalled();
    expect(s.writer.collectDeletionSnapshot).not.toHaveBeenCalled();
    expect(s.writer.deleteConversationCascade).not.toHaveBeenCalled();
  });

  it('сбой storage.trash после коммита не валит уже выполненное удаление', async () => {
    const s = makeService();
    s.storage.trash.mockRejectedValueOnce(new Error('silo down'));
    await expect(s.service.delete(ADMIN_ACTOR, CONV)).resolves.toBeUndefined();
    expect(s.writer.deleteConversationCascade).toHaveBeenCalledTimes(1);
  });
});
