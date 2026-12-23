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
  it('эмитит task.overdue и атомарное task.deadline_soon с фильтрацией секретного проекта', async () => {
    process.env.REDIS_URL = 'redis://localhost:6379';
    const friday = new Date('2026-12-18T10:00:00.000Z');
    const eventBus = { emit: vi.fn(async () => undefined) };
    const txRunner = { run: vi.fn(async (cb: (tx: string) => unknown) => cb('tx')) };
    const projects = {
      visibilityOf: vi.fn(async () => 'secret'),
      usersWithRoles: vi.fn(async () => ['cr', 'as', 'co1']),
    };
    const tasks = {
      findOverdueToNotify: vi.fn(async () => [
        {
          id: 't-over',
          number: 1,
          title: 'Просроченная',
          projectId: 'p-secret',
          deadline: new Date('2026-12-18T09:00:00.000Z'),
          creatorId: 'cr',
          assigneeId: 'as',
          participants: [{ userId: 'ext-obs', role: 'observer' }],
        },
      ]),
      markOverdueNotified: vi.fn(async () => undefined),
      claimOverdueNotified: vi.fn(async () => true),
      findByIdsWithParticipants: vi.fn(async (_tx: string, ids: readonly string[]) => {
        const all = [
          {
            id: 't-over',
            number: 1,
            title: 'Просроченная',
            projectId: 'p-secret',
            deadline: new Date('2026-12-18T09:00:00.000Z'),
            creatorId: 'cr',
            assigneeId: 'as',
            participants: [{ userId: 'ext-obs', role: 'observer' }],
          },
          {
            id: 't-soon',
            number: 2,
            title: 'На понедельник',
            projectId: 'p-secret',
            deadline: new Date('2026-12-21T14:00:00.000Z'),
            creatorId: 'cr',
            assigneeId: 'as',
            participants: [
              { userId: 'co1', role: 'coexecutor' },
              { userId: 'ext-obs', role: 'observer' },
            ],
          },
        ];
        return all.filter((row) => ids.includes(row.id));
      }),
      findDeadlineSoonToNotify: vi.fn(async () => [
        {
          id: 't-soon',
          number: 2,
          title: 'На понедельник',
          projectId: 'p-secret',
          deadline: new Date('2026-12-21T14:00:00.000Z'),
          creatorId: 'cr',
          assigneeId: 'as',
          participants: [
            { userId: 'co1', role: 'coexecutor' },
            { userId: 'ext-obs', role: 'observer' },
          ],
        },
        {
          id: 't-raced',
          number: 3,
          title: 'Успели сдвинуть срок',
          projectId: null,
          deadline: new Date('2026-12-21T15:00:00.000Z'),
          creatorId: 'cr',
          assigneeId: 'as',
          participants: [],
        },
      ]),
      claimDeadlineSoonNotified: vi.fn(
        async (_tx: string, task: { id: string }) => task.id === 't-soon',
      ),
    };
    const scanner = new OverdueScanner(
      txRunner as never,
      eventBus as never,
      tasks as never,
      { setContext: vi.fn(), warn: vi.fn() } as never,
      projects as never,
    );

    const count = await scanner.runOnce(friday);
    // t-raced не захвачена (claim=false) → итого 2 события, не 3.
    expect(count).toBe(2);
    // Раздельные короткие транзакции для выборок и батчей просрочки/напоминаний.
    expect(txRunner.run).toHaveBeenCalledTimes(4);
    expect(tasks.claimOverdueNotified).toHaveBeenCalledWith(
      'tx',
      expect.objectContaining({ id: 't-over' }),
      friday,
    );
    expect(tasks.claimDeadlineSoonNotified).toHaveBeenCalledTimes(2);
    // После захвата строки перечитываются одним батчем с участниками (защита от TOCTOU).
    expect(tasks.findByIdsWithParticipants).toHaveBeenCalledWith('tx', ['t-over']);
    expect(tasks.findByIdsWithParticipants).toHaveBeenCalledWith('tx', ['t-soon']);
    // В пятницу 18.12 граница soonEnd = конец понедельника 21.12 (20:59:59.999Z).
    const soonEnd = (tasks.findDeadlineSoonToNotify.mock.calls[0] as unknown[])[2] as Date;
    expect(soonEnd.toISOString()).toBe('2026-12-21T20:59:59.999Z');
    // В активных (незакрытых) задачах закрытого проекта прямые участники,
    // включая привлечённых вне проекта, сохраняют уведомления о сроках (#1794).
    expect(eventBus.emit).toHaveBeenCalledWith(
      'tx',
      TASK_EVENTS.OVERDUE,
      expect.objectContaining({ taskId: 't-over', audience: ['cr', 'as', 'ext-obs'] }),
      expect.anything(),
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      'tx',
      TASK_EVENTS.DEADLINE_SOON,
      expect.objectContaining({
        taskId: 't-soon',
        audience: ['cr', 'as', 'co1', 'ext-obs'],
        assigneeId: 'as',
        coexecutorIds: ['co1'],
      }),
      expect.anything(),
    );
    expect(eventBus.emit).toHaveBeenCalledTimes(2);
  });
});
