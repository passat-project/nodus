import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, Permission, TASK_EVENTS, type AuthUser } from '@nodus/contracts';

import { TimeService } from './time.service.js';

const TX = { kind: 'tx' } as const;

describe('TimeService.remove: зависший таймер деактивированного сотрудника (W3-09-5, #1918)', () => {
  it('администратор с task.manage_any может удалить зависший таймер деактивированного, но не активного сотрудника', async () => {
    const running = {
      id: 'e-run',
      taskId: 't1',
      userId: 'bob',
      minutes: 0,
      date: new Date('2026-12-27T00:00:00Z'),
      method: 'timer',
      startedAt: new Date('2026-12-27T09:00:00Z'),
      endedAt: null,
      pausedAt: null,
      accumulatedSeconds: 0,
      comment: null,
      createdAt: new Date('2026-12-27T09:00:00Z'),
    };
    const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(TX)) };
    const eventBus = { emit: vi.fn().mockResolvedValue(undefined) };
    const query = {
      visibleRow: vi.fn().mockResolvedValue({
        id: 't1',
        number: 10,
        title: 'Задача',
        projectId: null,
        parentId: null,
        creatorId: 'admin-1',
        assigneeId: 'bob',
        participants: [],
      }),
    };
    const repo = {
      findById: vi.fn().mockResolvedValue(running),
      findByIdInTx: vi.fn().mockResolvedValue(running),
      lockTask: vi.fn().mockResolvedValue(undefined),
      lockUserTimer: vi.fn().mockResolvedValue(undefined),
      delete: vi.fn().mockResolvedValue(undefined),
      recalcSpentMinutes: vi.fn().mockResolvedValue({
        id: 't1',
        number: 10,
        projectId: null,
        parentId: null,
        spentMinutes: 0,
        creatorId: 'admin-1',
        assigneeId: 'bob',
        participants: [],
      }),
    };
    const tasks = {
      findOne: vi.fn().mockResolvedValue({
        id: 't1',
        number: 10,
        title: 'Задача',
        projectId: null,
        parentId: null,
        deletedAt: null,
        creatorId: 'admin-1',
        assigneeId: 'bob',
        participants: [],
      }),
    };
    const profiles = {
      findRefs: vi.fn().mockResolvedValue([]),
      filterActiveUserIds: vi.fn().mockResolvedValue([]),
    };

    const service = new TimeService(
      txRunner as never,
      eventBus as never,
      query as never,
      repo as never,
      tasks as never,
      profiles as never,
    );

    const admin: AuthUser = {
      id: 'admin-1',
      email: 'admin@nodus.by',
      displayName: 'Админ',
      permissions: [Permission.TASK_MANAGE_ANY],
    };

    await service.remove(admin, 'e-run');
    expect(repo.lockUserTimer).toHaveBeenCalledWith(TX, 'bob');
    expect(repo.delete).toHaveBeenCalledWith(TX, 'e-run');
    expect(eventBus.emit).toHaveBeenCalledWith(
      TX,
      TASK_EVENTS.TIMER_STOPPED,
      expect.objectContaining({ userId: 'bob', entryId: 'e-run', hidden: true }),
      expect.anything(),
    );

    // Для активного сотрудника по-прежнему 409 CONFLICT.
    profiles.filterActiveUserIds.mockResolvedValue(['bob']);
    await expect(service.remove(admin, 'e-run')).rejects.toMatchObject({
      code: ErrorCode.CONFLICT,
    });
  });
});
