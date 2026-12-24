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
});
