import { describe, expect, it, vi } from 'vitest';
import { PROJECT_EVENTS } from '@nodus/contracts';

import {
  ProjectAccessLostWriter,
  ProjectParticipantsAccessLostHandler,
  ProjectRosterSyncedAccessLostHandler,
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
});
