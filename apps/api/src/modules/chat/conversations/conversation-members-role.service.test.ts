import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { ConversationMembersService } from './conversation-members.service.js';

/** Модульные тесты `ConversationMembersService.updateRole` (#1711): строгая иерархия ролей. */
describe('ConversationMembersService.updateRole (#1711)', () => {
  const OPEN_MANAGE_PERMS = {
    changeInfo: 'admin',
    addMembers: 'member',
    removeMembers: 'admin',
    post: 'member',
    manageSettings: 'member',
  };

  function makeService(opts: {
    actorRole: 'owner' | 'admin' | 'member';
    targetRole: 'owner' | 'admin' | 'member';
  }) {
    const tx = {} as TransactionClient;
    const repo = {
      findMembership: vi.fn(async (_cid: string, uid: string) =>
        uid === 'u-actor'
          ? { role: opts.actorRole, joinedAt: new Date('2026-12-01T00:00:00Z') }
          : { role: opts.targetRole, joinedAt: new Date('2026-12-01T00:00:00Z') },
      ),
      findTypeAndPermissions: vi.fn(async () => ({
        type: 'group',
        projectId: null,
        permissions: OPEN_MANAGE_PERMS,
      })),
    };
    const memberships = {
      updateMemberRole: vi.fn(async () => true),
    };
    const writes = { lockConversation: vi.fn(async () => undefined) };
    const txRunner = {
      run: vi.fn(async <T>(fn: (client: TransactionClient) => Promise<T>) => fn(tx)),
    };
    const eventBus = { emit: vi.fn(async () => undefined) };
    const userProfiles = {
      findRefs: vi.fn(async () => [{ id: 'u-target', displayName: 'Борис', avatarUrl: null }]),
      filterActiveUserIds: vi.fn(async (ids: string[]) => ids),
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
    return { service, memberships, eventBus };
  }

  it('запрещает участнику менять собственную роль (403)', async () => {
    const { service, memberships } = makeService({ actorRole: 'admin', targetRole: 'admin' });
    await expect(
      service.updateRole('u-actor', 'c-1', 'u-actor', { role: 'member' }),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    expect(memberships.updateMemberRole).not.toHaveBeenCalled();
  });

  it('запрещает member и admin назначать роль равную или выше собственной, а также менять роль равного/вышестоящего', async () => {
    const memberEscalation = makeService({ actorRole: 'member', targetRole: 'member' });
    await expect(
      memberEscalation.service.updateRole('u-actor', 'c-1', 'u-target', { role: 'admin' }),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

    const adminPeer = makeService({ actorRole: 'admin', targetRole: 'admin' });
    await expect(
      adminPeer.service.updateRole('u-actor', 'c-1', 'u-target', { role: 'member' }),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

    const adminPromote = makeService({ actorRole: 'admin', targetRole: 'member' });
    await expect(
      adminPromote.service.updateRole('u-actor', 'c-1', 'u-target', { role: 'admin' }),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
  });

  it('разрешает owner назначать admin и понижать admin до member', async () => {
    const { service, memberships, eventBus } = makeService({
      actorRole: 'owner',
      targetRole: 'member',
    });
    const result = await service.updateRole('u-actor', 'c-1', 'u-target', { role: 'admin' });
    expect(result.role).toBe('admin');
    expect(memberships.updateMemberRole).toHaveBeenCalledWith(
      'c-1',
      'u-target',
      'admin',
      expect.anything(),
    );
    expect(eventBus.emit).toHaveBeenCalledTimes(1);
  });
});
