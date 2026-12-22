import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { DEFAULT_CONVERSATION_PERMISSIONS } from '../permissions.js';
import { MAX_MEMBERS, ConversationMembersService } from './conversation-members.service.js';
import type { MemberRow } from './conversations.repository.js';

const CONV = '00000000-0000-4000-8000-000000000001';
const OWNER = '00000000-0000-4000-8000-000000000011';
const MEMBER = '00000000-0000-4000-8000-000000000013';
const PEER = '00000000-0000-4000-8000-000000000014';
const TX = 'tx-handle';

function membershipOf(userId: string, role: 'owner' | 'admin' | 'member'): MemberRow {
  return {
    conversationId: CONV,
    userId,
    role,
    lastReadSeq: 0n,
    lastReadAt: null,
    lastFeedReadSeq: 0n,
    lastFeedReadAt: null,
    joinedAt: new Date('2026-09-24T09:00:00Z'),
    pinned: false,
    muted: false,
    snoozed: false,
    hidden: false,
  };
}

function makeMembersService() {
  const repo = {
    findMembership: vi.fn(),
    findTypeAndPermissions: vi.fn(async () => ({
      id: CONV,
      type: 'group',
      systemKey: null,
      projectId: null,
      permissions: { ...DEFAULT_CONVERSATION_PERMISSIONS },
    })),
    findListItem: vi.fn(async () => ({ id: CONV })),
    listMembers: vi.fn<(_ids?: string[], _tx?: unknown) => Promise<MemberRow[]>>(async () => []),
    listMembersPage: vi.fn(async () => []),
    lockConversation: vi.fn(async () => undefined),
    addMembers: vi.fn(async (_conv: string, ids: string[]) => ids),
    updateMemberRole: vi.fn(async () => true),
  };
  const eventBus = { emit: vi.fn(async () => undefined) };
  const userProfiles = {
    findRefs: vi.fn(async (ids: string[]) =>
      ids.map((id) => ({ id, displayName: `User ${id}`, avatarUrl: null })),
    ),
    searchByDisplayName: vi.fn(async () => []),
    searchAllByDisplayName: vi.fn(async () => []),
    filterActiveUserIds: vi.fn(async (ids: string[]) => [...ids]),
    listDeactivatedIds: vi.fn(async () => [] as string[]),
  };
  const txRunner = { run: vi.fn((cb: (tx: string) => unknown) => cb(TX)) };
  const items = { toItem: vi.fn(async () => ({ id: CONV })) };
  const service = new ConversationMembersService(
    repo as never,
    repo as never,
    repo as never,
    items as never,
    txRunner as never,
    eventBus as never,
    userProfiles as never,
  );
  return { service, repo, eventBus, userProfiles };
}

describe('ConversationMembersService — уволенные участники (#1686)', () => {
  let s: ReturnType<typeof makeMembersService>;
  beforeEach(() => {
    s = makeMembersService();
    vi.clearAllMocks();
  });

  it('deactivatedOnly: обычному участнику — 403 FORBIDDEN', async () => {
    s.repo.findMembership.mockResolvedValue(membershipOf(MEMBER, 'member'));
    await expect(
      s.service.list({ id: MEMBER, permissions: [] }, CONV, { limit: 50, deactivatedOnly: true }),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
  });

  it('deactivatedOnly: владельцу — разрешён и фильтрует по includeUserIds', async () => {
    s.repo.findMembership.mockResolvedValue(membershipOf(OWNER, 'owner'));
    s.userProfiles.listDeactivatedIds.mockResolvedValue([PEER]);
    await s.service.list({ id: OWNER, permissions: [] }, CONV, {
      limit: 50,
      deactivatedOnly: true,
    });
    expect(s.repo.listMembersPage).toHaveBeenCalledWith(
      CONV,
      expect.objectContaining({ includeUserIds: [PEER] }),
    );
  });

  it('updateRole: смена роли уволенного участника запрещена (409 CHAT_PEER_DEACTIVATED)', async () => {
    s.repo.findMembership.mockImplementation((_conv: string, uid: string) =>
      Promise.resolve(
        uid === OWNER ? membershipOf(OWNER, 'owner') : membershipOf(MEMBER, 'member'),
      ),
    );
    s.userProfiles.filterActiveUserIds.mockResolvedValue([]);
    await expect(
      s.service.updateRole(OWNER, CONV, MEMBER, { role: 'admin' }),
    ).rejects.toMatchObject({ code: ErrorCode.CHAT_PEER_DEACTIVATED });
    expect(s.repo.updateMemberRole).not.toHaveBeenCalled();
  });

  it('199 активных + 5 уволенных + 1 активный = 200 — квоту не съедают', async () => {
    s.repo.findMembership.mockResolvedValue(membershipOf(MEMBER, 'member'));
    const active199 = Array.from({ length: MAX_MEMBERS - 1 }, (_, i) => `u-${i}`);
    const fired5 = Array.from({ length: 5 }, (_, i) => `fired-${i}`);
    s.repo.listMembers.mockImplementation((_ids?: string[], tx?: unknown) =>
      Promise.resolve(
        tx ? [...active199, ...fired5].map((userId) => membershipOf(userId, 'member')) : [],
      ),
    );
    s.userProfiles.filterActiveUserIds.mockImplementation(async (ids: string[]) =>
      ids.filter((id) => id === PEER || active199.includes(id)),
    );
    await s.service.add(MEMBER, CONV, { userIds: [PEER] });
    expect(s.repo.addMembers).toHaveBeenCalledWith(CONV, [PEER], TX);
  });
});
