import { describe, expect, it, vi } from 'vitest';

import {
  emitDeleteSideEffectEvents,
  queryChildrenWithParticipants,
  queryParentAudienceIds,
  stopTaskRunningTimers,
  syncTaskTimeEntriesProject,
} from './task-tree-audience.helper.js';

describe('task-tree-audience.helper (#1452, #1454)', () => {
  it('queryParentAudienceIds возвращает уникальных участников живого родителя и [] для null', async () => {
    const findFirst = vi.fn().mockResolvedValue({
      creatorId: 'u-1',
      assigneeId: 'u-2',
      participants: [{ userId: 'u-2' }, { userId: 'u-3' }],
    });
    const tx = { task: { findFirst } } as never;

    expect(await queryParentAudienceIds(tx, null)).toEqual([]);
    expect(findFirst).not.toHaveBeenCalled();

    const ids = await queryParentAudienceIds(tx, 'parent-1');
    expect(ids).toEqual(['u-1', 'u-2', 'u-3']);
  });

  it('queryChildrenWithParticipants читает только живых детей (deletedAt: null)', async () => {
    const findMany = vi
      .fn()
      .mockResolvedValue([
        { id: 'c-1', number: 2, creatorId: 'u-1', assigneeId: 'u-2', participants: [] },
      ]);
    const tx = { task: { findMany } } as never;
    const rows = await queryChildrenWithParticipants(tx, 'p-1');
    expect(rows).toHaveLength(1);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { parentId: 'p-1', deletedAt: null } }),
    );
  });

  it('syncTaskTimeEntriesProject обновляет projectId всех записей времени задачи', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 3 });
    const tx = { timeEntry: { updateMany } } as never;
    await syncTaskTimeEntriesProject(tx, 'task-1', 'proj-2');
    expect(updateMany).toHaveBeenCalledWith({
      where: { taskId: 'task-1' },
      data: { projectId: 'proj-2' },
    });
  });

  it('stopTaskRunningTimers закрывает открытые таймеры удаляемой задачи и возвращает их владельцев', async () => {
    const startedAt = new Date('2026-12-12T10:00:00Z');
    const now = new Date('2026-12-12T10:15:00Z');
    const findMany = vi
      .fn()
      .mockResolvedValue([
        { id: 'te-1', userId: 'u-1', startedAt, pausedAt: null, accumulatedSeconds: 0 },
      ]);
    const update = vi.fn().mockResolvedValue({});
    const tx = { timeEntry: { findMany, update } } as never;

    const stopped = await stopTaskRunningTimers(tx, 'task-del', now);
    expect(stopped).toEqual([{ id: 'te-1', userId: 'u-1' }]);
    expect(update).toHaveBeenCalledWith({
      where: { id: 'te-1' },
      data: { endedAt: now, pausedAt: null, minutes: 15 },
    });
  });

  it('закрытый проект: отсекает внешних участников в закрытой задаче и сохраняет в активной (#1794)', async () => {
    const projects = {
      visibilityOf: vi.fn(async () => 'secret' as const),
      usersWithRoles: vi.fn(async () => ['member-1']),
    };
    const findFirst = vi.fn().mockResolvedValue({
      projectId: 'proj-secret',
      systemState: 'closed',
      creatorId: 'member-1',
      assigneeId: 'outsider-1',
      participants: [{ userId: 'outsider-2' }],
    });
    const tx = { task: { findFirst } } as never;

    const parentIds = await queryParentAudienceIds(tx, 'parent-1', projects as never);
    expect(parentIds).toEqual(['member-1']);

    const emit = vi.fn(async () => void 0);
    await emitDeleteSideEffectEvents({ emit } as never, tx, {
      actorId: 'member-1',
      taskId: 'parent-1',
      taskNumber: 10,
      heirId: null,
      heirAudience: [],
      stoppedTimers: [],
      projects: projects as never,
      children: [
        {
          id: 'child-closed',
          number: 11,
          projectId: 'proj-secret',
          systemState: 'closed',
          creatorId: 'member-1',
          assigneeId: 'outsider-1',
          participants: [{ userId: 'outsider-2' }],
        },
        {
          id: 'child-active',
          number: 12,
          projectId: 'proj-secret',
          systemState: 'active',
          creatorId: 'member-1',
          assigneeId: 'outsider-1',
          participants: [{ userId: 'outsider-2' }],
        },
      ],
    });
    expect(emit).toHaveBeenCalledWith(
      tx,
      'task.updated',
      expect.objectContaining({ taskId: 'child-closed', audience: ['member-1'] }),
      expect.anything(),
    );
    expect(emit).toHaveBeenCalledWith(
      tx,
      'task.updated',
      expect.objectContaining({
        taskId: 'child-active',
        audience: ['member-1', 'outsider-1', 'outsider-2'],
      }),
      expect.anything(),
    );
  });
});
