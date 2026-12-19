import { describe, expect, it, vi } from 'vitest';
import { TASK_EVENTS } from '@nodus/contracts';

import { OverdueScanner } from './overdue.scanner.js';

vi.mock('../../../core/redis/redis-connection.js', () => ({
  createRedisClient: vi.fn(() => ({ disconnect: vi.fn() })),
  duplicateRedisClient: vi.fn(() => ({ disconnect: vi.fn() })),
}));
vi.mock('bullmq', () => ({
  Queue: vi.fn(function QueueMock() {
    return { upsertJobScheduler: vi.fn(), close: vi.fn() };
  }),
  Worker: vi.fn(function WorkerMock() {
    return { on: vi.fn(), close: vi.fn() };
  }),
}));

describe('OverdueScanner.runOnce (#37, #1676)', () => {
  it('эмитит task.overdue и однократное task.deadline_soon (в пятницу окно включает понедельник)', async () => {
    process.env.REDIS_URL = 'redis://localhost:6379';
    const friday = new Date('2026-12-18T10:00:00.000Z');
    const eventBus = { emit: vi.fn(async () => undefined) };
    const txRunner = { run: vi.fn(async (cb: (tx: string) => unknown) => cb('tx')) };
    const tasks = {
      findOverdueToNotify: vi.fn(async () => [
        {
          id: 't-over',
          number: 1,
          title: 'Просроченная',
          deadline: new Date('2026-12-18T09:00:00.000Z'),
          creatorId: 'cr',
          assigneeId: 'as',
          participants: [],
        },
      ]),
      markOverdueNotified: vi.fn(async () => undefined),
      findDeadlineSoonToNotify: vi.fn(async () => [
        {
          id: 't-soon',
          number: 2,
          title: 'На понедельник',
          deadline: new Date('2026-12-21T14:00:00.000Z'),
          creatorId: 'cr',
          assigneeId: 'as',
          participants: [
            { userId: 'co1', role: 'coexecutor' },
            { userId: 'obs1', role: 'observer' },
          ],
        },
      ]),
      markDeadlineSoonNotified: vi.fn(async () => undefined),
    };
    const scanner = new OverdueScanner(
      txRunner as never,
      eventBus as never,
      tasks as never,
      { setContext: vi.fn(), warn: vi.fn() } as never,
    );

    const count = await scanner.runOnce(friday);
    expect(count).toBe(2);
    expect(tasks.markOverdueNotified).toHaveBeenCalledWith('tx', 't-over', friday);
    expect(tasks.markDeadlineSoonNotified).toHaveBeenCalledWith('tx', 't-soon', friday);
    // В пятницу 18.12 граница soonEnd = конец понедельника 21.12 (20:59:59.999Z).
    const soonEnd = (tasks.findDeadlineSoonToNotify.mock.calls[0] as unknown[])[2] as Date;
    expect(soonEnd.toISOString()).toBe('2026-12-21T20:59:59.999Z');
    expect(eventBus.emit).toHaveBeenCalledWith(
      'tx',
      TASK_EVENTS.OVERDUE,
      expect.objectContaining({ taskId: 't-over' }),
      expect.anything(),
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      'tx',
      TASK_EVENTS.DEADLINE_SOON,
      expect.objectContaining({
        taskId: 't-soon',
        assigneeId: 'as',
        coexecutorIds: ['co1'],
      }),
      expect.anything(),
    );
  });
});
