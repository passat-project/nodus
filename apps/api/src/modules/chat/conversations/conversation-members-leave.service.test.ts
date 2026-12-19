import { describe, expect, it, vi } from 'vitest';
import { CHAT_EVENTS, ErrorCode } from '@nodus/contracts';

import { DEFAULT_CONVERSATION_PERMISSIONS } from '../permissions.js';
import { ConversationMembersService } from './conversation-members.service.js';

const CONV = '00000000-0000-4000-8000-000000000001';
const OWNER = '00000000-0000-4000-8000-000000000011';
const ADMIN = '00000000-0000-4000-8000-000000000012';
const MEMBER = '00000000-0000-4000-8000-000000000013';
const TX = 'tx-handle';

function makeLeaveService(
  overrides: {
    actorRole?: string;
    type?: string;
    projectId?: string | null;
    systemKey?: string | null;
    nextOwner?: { userId: string } | null;
    isMember?: boolean;
  } = {},
) {
  const {
    actorRole = 'member',
    type = 'group',
    projectId = null,
    systemKey = null,
    nextOwner = null,
    isMember = true,
  } = overrides;

  const repo = {
    findMembership: vi.fn(async () =>
      isMember ? { conversationId: CONV, userId: MEMBER, role: actorRole } : null,
    ),
    findTypeAndPermissions: vi.fn(async () => ({
      id: CONV,
      type,
      projectId,
      systemKey,
      permissions: DEFAULT_CONVERSATION_PERMISSIONS,
    })),
  };
  const writes = { lockConversation: vi.fn(async () => undefined) };
  const memberships = {
    listNextOwnerCandidates: vi.fn(async () => (nextOwner ? [nextOwner.userId] : [])),
    updateMemberRole: vi.fn(async () => true),
    removeMember: vi.fn(async () => true),
  };
  const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(TX)) };
  const eventBus = { emit: vi.fn(async () => undefined) };
  const userProfiles = {
    filterActiveUserIds: vi.fn(async (ids: string[]) => new Set(ids)),
  };
  const service = new ConversationMembersService(
    repo as never,
    writes as never,
    memberships as never,
    {} as never,
    txRunner as never,
    eventBus as never,
    userProfiles as never,
  );
  return { service, repo, writes, memberships, eventBus, userProfiles };
}

describe('ConversationMembersService.leave (#1687)', () => {
  it('обычный участник (member) и модератор (admin) выходят из группы с left: true', async () => {
    for (const actorRole of ['member', 'admin'] as const) {
      const s = makeLeaveService({ actorRole });
      await s.service.leave(MEMBER, CONV);
      expect(s.writes.lockConversation).toHaveBeenCalledWith(CONV, TX);
      expect(s.memberships.listNextOwnerCandidates).not.toHaveBeenCalled();
      expect(s.memberships.removeMember).toHaveBeenCalledWith(CONV, MEMBER, TX);
      expect(s.eventBus.emit).toHaveBeenCalledWith(
        TX,
        CHAT_EVENTS.MEMBER_REMOVED,
        { conversationId: CONV, userId: MEMBER, actorId: MEMBER, left: true },
        { actorId: MEMBER, aggregateType: 'conversation', aggregateId: CONV },
      );
    }
  });

  it('владелец (owner) при выходе автоматически передаёт роль старшему участнику', async () => {
    const s = makeLeaveService({ actorRole: 'owner', nextOwner: { userId: ADMIN } });
    await s.service.leave(OWNER, CONV);

    expect(s.memberships.listNextOwnerCandidates).toHaveBeenCalledWith(CONV, OWNER, TX);
    expect(s.userProfiles.filterActiveUserIds).toHaveBeenCalledWith([ADMIN]);
    expect(s.memberships.updateMemberRole).toHaveBeenCalledWith(CONV, ADMIN, 'owner', TX);
    expect(s.eventBus.emit).toHaveBeenCalledWith(
      TX,
      CHAT_EVENTS.MEMBER_ROLE_CHANGED,
      { conversationId: CONV, userId: ADMIN, role: 'owner', actorId: OWNER },
      { actorId: OWNER, aggregateType: 'conversation', aggregateId: CONV },
    );
    expect(s.eventBus.emit).toHaveBeenCalledWith(
      TX,
      CHAT_EVENTS.MEMBER_REMOVED,
      { conversationId: CONV, userId: OWNER, actorId: OWNER, left: true },
      { actorId: OWNER, aggregateType: 'conversation', aggregateId: CONV },
    );
  });

  it('последний участник (owner без кандидатов) выходит без смены роли', async () => {
    const s = makeLeaveService({ actorRole: 'owner', nextOwner: null });
    await s.service.leave(OWNER, CONV);
    expect(s.memberships.updateMemberRole).not.toHaveBeenCalled();
    expect(s.memberships.removeMember).toHaveBeenCalledWith(CONV, OWNER, TX);
  });

  it('не передаёт роль owner уволенному (неактивному) кандидату (#1687)', async () => {
    const s = makeLeaveService({ actorRole: 'owner', nextOwner: { userId: ADMIN } });
    s.userProfiles.filterActiveUserIds.mockResolvedValueOnce(new Set());
    await s.service.leave(OWNER, CONV);
    expect(s.memberships.updateMemberRole).not.toHaveBeenCalled();
    expect(s.memberships.removeMember).toHaveBeenCalledWith(CONV, OWNER, TX);
  });

  it('разрешает выход из ручного канала без проекта и systemKey', async () => {
    const s = makeLeaveService({ type: 'project_channel', projectId: null, systemKey: null });
    await s.service.leave(MEMBER, CONV);
    expect(s.memberships.removeMember).toHaveBeenCalledWith(CONV, MEMBER, TX);
  });

  it('запрещает выход из системных, сущностных, личных бесед и каналов проекта', async () => {
    const forbidden = [
      { type: 'direct' },
      { type: 'task' },
      { type: 'letter' },
      { type: 'project_chat' },
      { type: 'project_node' },
      { type: 'project_channel', projectId: '00000000-0000-4000-8000-0000000000p1' },
      { type: 'group', systemKey: 'company_general' },
      { type: 'project_channel', projectId: null, systemKey: 'company_news' },
    ];
    for (const cfg of forbidden) {
      const s = makeLeaveService(cfg);
      await expect(s.service.leave(MEMBER, CONV)).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_FAILED,
      });
      expect(s.memberships.removeMember).not.toHaveBeenCalled();
    }
  });

  it('не-участник получает NOT_FOUND', async () => {
    const s = makeLeaveService({ isMember: false });
    await expect(s.service.leave(MEMBER, CONV)).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
  });
});
