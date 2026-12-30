import { describe, expect, it, vi } from 'vitest';

import { TimeEntriesRepository } from './time-entries.repository.js';

describe('TimeEntriesRepository (W3-19 / W3-20)', () => {
  it('pauseTimer добавляет ABA-сверку startedAt и accumulatedSeconds в where при передаче expected', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const repo = new TimeEntriesRepository({} as never);
    const startedAt = new Date('2026-12-24T10:00:00Z');
    const pausedAt = new Date('2026-12-24T10:05:00Z');

    const ok = await repo.pauseTimer({ timeEntry: { updateMany } } as never, 'e1', pausedAt, 360, {
      startedAt,
      accumulatedSeconds: 60,
    });

    expect(ok).toBe(true);
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'e1', endedAt: null, pausedAt: null, startedAt, accumulatedSeconds: 60 },
      data: { pausedAt, accumulatedSeconds: 360 },
    });
  });

  it('pauseTimer без expected сохраняет обратную совместимость', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const repo = new TimeEntriesRepository({} as never);
    const pausedAt = new Date('2026-12-24T10:05:00Z');

    await repo.pauseTimer({ timeEntry: { updateMany } } as never, 'e1', pausedAt, 300);

    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'e1', endedAt: null, pausedAt: null },
      data: { pausedAt, accumulatedSeconds: 300 },
    });
  });

  it('resumeTimer добавляет точную ABA-сверку pausedAt при передаче expected', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const repo = new TimeEntriesRepository({} as never);
    const pausedAt = new Date('2026-12-24T10:05:00Z');
    const startedAt = new Date('2026-12-24T10:10:00Z');

    const ok = await repo.resumeTimer({ timeEntry: { updateMany } } as never, 'e1', startedAt, {
      pausedAt,
    });

    expect(ok).toBe(true);
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'e1', endedAt: null, pausedAt },
      data: { pausedAt: null, startedAt },
    });
  });

  it('resumeTimer без expected проверяет pausedAt: { not: null }', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const repo = new TimeEntriesRepository({} as never);
    const startedAt = new Date('2026-12-24T10:10:00Z');

    await repo.resumeTimer({ timeEntry: { updateMany } } as never, 'e1', startedAt);

    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'e1', endedAt: null, pausedAt: { not: null } },
      data: { pausedAt: null, startedAt },
    });
  });

  it('findOpenTimersByProject при пустом userIds не обращается к БД', async () => {
    const findMany = vi.fn();
    const repo = new TimeEntriesRepository({ timeEntry: { findMany } } as never);

    expect(await repo.findOpenTimersByProject('p1', [])).toEqual([]);
    expect(findMany).not.toHaveBeenCalled();
  });

  it('summarizeVisibleByUser агрегирует закрытые записи с visibleTasksWhere, маскирует hiddenProjectIds и держит limit (#1855)', async () => {
    const groupBy = vi.fn().mockResolvedValue([
      { taskId: 't-visible', _sum: { minutes: 120 }, _count: { _all: 3 } },
      { taskId: 't-hidden-proj', _sum: { minutes: 60 }, _count: { _all: 1 } },
      { taskId: 't-extra', _sum: { minutes: 30 }, _count: { _all: 1 } },
    ]);
    const taskFindMany = vi.fn().mockResolvedValue([
      { id: 't-visible', number: 10, title: 'Открытая', projectId: 'p-open' },
      { id: 't-hidden-proj', number: 11, title: 'Внешняя в закрытом', projectId: 'p-secret' },
    ]);
    const repo = new TimeEntriesRepository({
      timeEntry: { groupBy },
      task: { findMany: taskFindMany },
    } as never);

    const from = new Date('2026-12-01T00:00:00.000Z');
    const to = new Date('2026-12-31T00:00:00.000Z');
    const res = await repo.summarizeVisibleByUser({
      userId: 'u-1',
      from,
      to,
      hiddenProjectIds: ['p-secret'],
      taskWhere: { deletedAt: null },
      limit: 2,
    });

    expect(groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        by: ['taskId'],
        where: expect.objectContaining({
          userId: 'u-1',
          date: { gte: from, lte: to },
          NOT: { method: 'timer', endedAt: null },
        }),
      }),
    );
    expect(taskFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ['t-visible', 't-hidden-proj'] } } }),
    );
    expect(res).toEqual({
      totalMinutes: 210,
      totalEntries: 5,
      tasksCount: 3,
      byTask: [
        {
          taskId: 't-visible',
          number: 10,
          title: 'Открытая',
          projectId: 'p-open',
          projectName: null,
          minutes: 120,
          entriesCount: 3,
        },
        {
          taskId: 't-hidden-proj',
          number: 11,
          title: 'Внешняя в закрытом',
          projectId: null,
          projectName: null,
          minutes: 60,
          entriesCount: 1,
        },
      ],
    });
  });

  it('summarizeVisibleByUser отсекает скрытый projectId и при пустом результате не делает task.findMany (#1855)', async () => {
    const groupBy = vi.fn().mockResolvedValue([]);
    const taskFindMany = vi.fn();
    const repo = new TimeEntriesRepository({
      timeEntry: { groupBy },
      task: { findMany: taskFindMany },
    } as never);
    const from = new Date('2026-12-01T00:00:00.000Z');
    const to = new Date('2026-12-31T00:00:00.000Z');

    // Скрытый проект → fail-closed пустая сводка даже без groupBy.
    expect(
      await repo.summarizeVisibleByUser({
        userId: 'u-1',
        from,
        to,
        projectId: 'p-secret',
        hiddenProjectIds: ['p-secret'],
        taskWhere: { deletedAt: null },
        limit: 10,
      }),
    ).toEqual({ totalMinutes: 0, totalEntries: 0, tasksCount: 0, byTask: [] });
    expect(groupBy).not.toHaveBeenCalled();

    // Пустой результат groupBy → без task.findMany.
    expect(
      await repo.summarizeVisibleByUser({
        userId: 'u-1',
        from,
        to,
        hiddenProjectIds: [],
        taskWhere: { deletedAt: null },
        limit: 10,
      }),
    ).toEqual({ totalMinutes: 0, totalEntries: 0, tasksCount: 0, byTask: [] });
    expect(taskFindMany).not.toHaveBeenCalled();
  });
});
