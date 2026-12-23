import { describe, expect, it, vi } from 'vitest';
import { PROJECT_EVENTS } from '@nodus/contracts';

import { ProjectAccessLostWriter } from './project-access-lost.handler.js';

/** Тесты сохранения уведомлений активных задач при потере доступа к закрытому проекту (#1794). */
describe('ProjectAccessLostWriter (#1794)', () => {
  const makeWriter = () => {
    const service = {
      purgeBySourceForUsers: vi.fn(async () => undefined),
      purgeBySourcesForUsers: vi.fn(async () => undefined),
      purgeByUserSources: vi.fn(async () => undefined),
    };
    const featureFlags = { isEnabled: vi.fn(async () => true) };
    const projects = { visibilityOf: vi.fn(async () => 'secret') };
    const projectChat = {
      roster: vi.fn(async () => ({ managerId: 'u-mgr', memberIds: [] })),
    };
    const taskProjects = {
      taskIdsOfProject: vi.fn(async () => ['t-active', 't-closed']),
      activeParticipantTaskIds: vi.fn(async () => new Map([['u-removed', new Set(['t-active'])]])),
      projectIdsOf: vi.fn(
        async () =>
          new Map([
            ['t-active', 'p-1'],
            ['t-closed', 'p-1'],
          ]),
      ),
    };
    const accessRepo = {
      findSourceIdsByUsers: vi.fn(async (kind: string) =>
        kind === 'project'
          ? [{ userId: 'u-removed', sourceId: 'p-1' }]
          : [
              { userId: 'u-removed', sourceId: 't-active' },
              { userId: 'u-removed', sourceId: 't-closed' },
            ],
      ),
    };
    const roleMembership = {
      effectivePermissions: vi.fn(async () => []),
      holdersOf: vi.fn(async () => []),
      userIdsWithPermission: vi.fn(async () => []),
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
    return { writer, service };
  };

  it('при снятии участника из закрытого проекта чистит закрытую задачу, но сохраняет уведомления активной', async () => {
    const { writer, service } = makeWriter();
    await writer.handle({
      id: 'ev-1',
      type: PROJECT_EVENTS.PARTICIPANTS_CHANGED,
      payload: { projectId: 'p-1', changedUserIds: ['u-removed'] },
      createdAt: new Date().toISOString(),
      actorId: 'u-mgr',
      aggregateType: 'project',
      aggregateId: 'p-1',
    });

    expect(service.purgeBySourceForUsers).toHaveBeenCalledWith('project', 'p-1', ['u-removed']);
    expect(service.purgeByUserSources).toHaveBeenCalledWith('task', 'u-removed', ['t-closed']);
  });

  it('при отзыве PROJECT_VIEW_SECRET сохраняет уведомления активных задач с прямым участием', async () => {
    const { writer, service } = makeWriter();
    await writer.handleRoleAccessChanged({
      id: 'ev-2',
      type: 'role.access_changed',
      payload: { roleId: 'r-1', reason: 'permissions', userIds: ['u-removed'] },
      createdAt: new Date().toISOString(),
      actorId: 'u-mgr',
      aggregateType: 'role',
      aggregateId: 'r-1',
    });

    expect(service.purgeByUserSources).toHaveBeenCalledWith('project', 'u-removed', ['p-1']);
    expect(service.purgeByUserSources).toHaveBeenCalledWith('task', 'u-removed', ['t-closed']);
  });
});
