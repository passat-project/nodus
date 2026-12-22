import { describe, expect, it, vi } from 'vitest';
import { DIRECTORY_EVENTS, PROJECT_EVENTS } from '@nodus/contracts';

import {
  ProjectAccessLostWriter,
  ProjectParticipantsAccessLostHandler,
  ProjectRoleAccessLostHandler,
  ProjectRosterSyncedAccessLostHandler,
  ProjectUpdatedAccessLostHandler,
} from './project-access-lost.handler.js';

function makeEvent<T>(type: string, payload: T) {
  return { id: 'evt-1', type, payload, actorId: 'actor-1', occurredAt: new Date() } as never;
}

describe('ProjectAccessLostHandler (#1416, AUD-011)', () => {
  it('очищает уведомления снятых участников секретного проекта, сохраняя оставшихся в составе', async () => {
    const service = { purgeBySourceForUsers: vi.fn().mockResolvedValue(undefined) };
    const featureFlags = { isEnabled: vi.fn().mockResolvedValue(true) };
    const projects = { visibilityOf: vi.fn().mockResolvedValue('secret') };
    const projectChat = {
      roster: vi.fn().mockResolvedValue({ managerId: 'u-mgr', memberIds: ['u-stay'] }),
    };

    const writer = new ProjectAccessLostWriter(
      service as never,
      featureFlags as never,
      projects as never,
      projectChat as never,
    );
    const partHandler = new ProjectParticipantsAccessLostHandler(writer);

    await partHandler.handle(
      makeEvent(PROJECT_EVENTS.PARTICIPANTS_CHANGED, {
        projectId: 'p-secret',
        changedUserIds: ['u-stay', 'u-removed'],
        changes: [{ userId: 'u-removed', action: 'removed' }],
      }),
    );

    expect(service.purgeBySourceForUsers).toHaveBeenCalledWith('project', 'p-secret', [
      'u-removed',
    ]);
  });

  it('не трогает уведомления открытого проекта и учитывает выключенный флаг notifications', async () => {
    const service = { purgeBySourceForUsers: vi.fn() };
    const featureFlags = {
      isEnabled: vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true),
    };
    const projects = { visibilityOf: vi.fn().mockResolvedValue('open') };
    const projectChat = { roster: vi.fn() };

    const writer = new ProjectAccessLostWriter(
      service as never,
      featureFlags as never,
      projects as never,
      projectChat as never,
    );
    const rosterHandler = new ProjectRosterSyncedAccessLostHandler(writer);

    await rosterHandler.handle(
      makeEvent(PROJECT_EVENTS.ROSTER_SYNCED, {
        projectId: 'p-1',
        changedUserIds: ['u-1'],
      }),
    );
    await rosterHandler.handle(
      makeEvent(PROJECT_EVENTS.ROSTER_SYNCED, {
        projectId: 'p-open',
        changedUserIds: ['u-1'],
      }),
    );

    expect(service.purgeBySourceForUsers).not.toHaveBeenCalled();
  });

  it('при переводе open → secret пакетно чистит уведомления проекта и его задач у всех вне состава, сохраняя PROJECT_VIEW_SECRET', async () => {
    const service = {
      purgeBySourceForUsers: vi.fn().mockResolvedValue(1),
      purgeBySourcesForUsers: vi.fn().mockResolvedValue(1),
    };
    const featureFlags = { isEnabled: vi.fn().mockResolvedValue(true) };
    const projects = { visibilityOf: vi.fn().mockResolvedValue('secret') };
    const projectChat = {
      roster: vi.fn().mockResolvedValue({ managerId: 'u-mgr', memberIds: ['u-member'] }),
    };
    const accessRepo = {
      findUserIdsBySource: vi.fn().mockResolvedValue(['u-mgr', 'u-outsider', 'u-director']),
      findUserIdsBySources: vi
        .fn()
        .mockResolvedValue(new Map([['t-1', ['u-member', 'u-task-outsider', 'u-director']]])),
    };
    const taskProjects = {
      taskIdsOfProject: vi.fn().mockResolvedValue(['t-1', 't-2']),
    };
    const roleMembership = {
      holdersOf: vi.fn().mockResolvedValue([{ id: 'u-director', displayName: 'Директор' }]),
    };

    const writer = new ProjectAccessLostWriter(
      service as never,
      featureFlags as never,
      projects as never,
      projectChat as never,
      accessRepo as never,
      taskProjects as never,
      roleMembership as never,
    );
    const updatedHandler = new ProjectUpdatedAccessLostHandler(writer);

    await updatedHandler.handle(
      makeEvent(PROJECT_EVENTS.UPDATED, {
        projectId: 'p-secret',
        fields: ['visibility'],
      }),
    );

    expect(service.purgeBySourceForUsers).toHaveBeenCalledWith('project', 'p-secret', [
      'u-outsider',
    ]);
    expect(service.purgeBySourcesForUsers).toHaveBeenCalledWith(
      'task',
      ['t-1'],
      ['u-task-outsider'],
    );
  });

  it('при отзыве PROJECT_VIEW_SECRET по ROLE_ACCESS_CHANGED чистит уведомления секретного проекта и его задач', async () => {
    const service = {
      purgeBySourceForUsers: vi.fn(),
      purgeBySourcesForUsers: vi.fn(),
      purgeByUserSources: vi.fn().mockResolvedValue(true),
    };
    const featureFlags = { isEnabled: vi.fn().mockResolvedValue(true) };
    const projects = { visibilityOf: vi.fn().mockResolvedValue('secret') };
    const projectChat = {
      roster: vi.fn().mockResolvedValue({ managerId: 'u-mgr', memberIds: [] }),
    };
    const accessRepo = {
      findSourceIdsByUsers: vi
        .fn()
        .mockResolvedValue([{ userId: 'u-former-dir', sourceId: 'p-secret' }]),
    };
    const taskProjects = {
      taskIdsOfProject: vi.fn().mockResolvedValue(['t-10']),
    };
    const roleMembership = {
      effectivePermissions: vi.fn().mockResolvedValue([]),
    };

    const writer = new ProjectAccessLostWriter(
      service as never,
      featureFlags as never,
      projects as never,
      projectChat as never,
      accessRepo as never,
      taskProjects as never,
      roleMembership as never,
    );
    const roleHandler = new ProjectRoleAccessLostHandler(writer);

    await roleHandler.handle(
      makeEvent(DIRECTORY_EVENTS.ROLE_ACCESS_CHANGED, {
        roleId: 'role-dir',
        reason: 'permissions',
        userIds: ['u-former-dir'],
      }),
    );

    expect(service.purgeByUserSources).toHaveBeenCalledWith('project', 'u-former-dir', [
      'p-secret',
    ]);
    expect(service.purgeByUserSources).toHaveBeenCalledWith('task', 'u-former-dir', ['t-10']);
  });

  it('при отзыве PROJECT_VIEW_SECRET чистит task-уведомления секретного проекта, даже если у пользователя нет project-уведомлений', async () => {
    const service = {
      purgeBySourceForUsers: vi.fn(),
      purgeBySourcesForUsers: vi.fn(),
      purgeByUserSources: vi.fn().mockResolvedValue(true),
    };
    const featureFlags = { isEnabled: vi.fn().mockResolvedValue(true) };
    const projects = {
      visibilityOf: vi
        .fn()
        .mockImplementation(async (projectId: string) =>
          projectId === 'p-secret' ? 'secret' : 'open',
        ),
    };
    const projectChat = {
      roster: vi.fn().mockResolvedValue({ managerId: 'u-mgr', memberIds: ['u-member'] }),
    };
    const accessRepo = {
      findSourceIdsByUsers: vi.fn().mockImplementation(async (sourceType: string) =>
        sourceType === 'project'
          ? []
          : [
              { userId: 'u-former-dir', sourceId: 't-secret-1' },
              { userId: 'u-former-dir', sourceId: 't-secret-2' },
              { userId: 'u-former-dir', sourceId: 't-open-1' },
              { userId: 'u-member', sourceId: 't-secret-1' },
            ],
      ),
    };
    const taskProjects = {
      projectIdsOf: vi.fn().mockResolvedValue(
        new Map([
          ['t-secret-1', 'p-secret'],
          ['t-secret-2', 'p-secret'],
          ['t-open-1', 'p-open'],
        ]),
      ),
    };
    const roleMembership = {
      effectivePermissions: vi.fn().mockResolvedValue([]),
    };

    const writer = new ProjectAccessLostWriter(
      service as never,
      featureFlags as never,
      projects as never,
      projectChat as never,
      accessRepo as never,
      taskProjects as never,
      roleMembership as never,
    );
    const roleHandler = new ProjectRoleAccessLostHandler(writer);

    await roleHandler.handle(
      makeEvent(DIRECTORY_EVENTS.ROLE_ACCESS_CHANGED, {
        roleId: 'role-dir',
        reason: 'permissions',
        userIds: ['u-former-dir', 'u-member'],
      }),
    );

    expect(service.purgeByUserSources).toHaveBeenCalledTimes(1);
    expect(service.purgeByUserSources).toHaveBeenCalledWith('task', 'u-former-dir', [
      't-secret-1',
      't-secret-2',
    ]);
  });
});
