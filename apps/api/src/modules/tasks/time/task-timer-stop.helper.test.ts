import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, TASK_EVENTS, type AuthUser } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { stopOpenTimersForTaskUsers } from './task-timer-stop.helper.js';
import { TimeService } from './time.service.js';

const TX = { tx: true };
const USER = { id: 'bob', displayName: 'Боб', permissions: [] } as unknown as AuthUser;
const ROW = {
  id: 't1',
  number: 7,
  title: 'Задача',
  projectId: null as string | null,
  systemState: 'in_progress',
  confidential: false,
  deletedAt: null as Date | null,
  creatorId: 'alice',
  assigneeId: 'bob',
  participants: [],
};

function openTimer(overrides: Record<string, unknown> = {}) {
  return {
    id: 'e1',
    taskId: 't1',
    userId: 'bob',
    method: 'timer',
    minutes: 0,
    startedAt: new Date('2026-11-30T10:00:00Z'),
    endedAt: null,
    pausedAt: null,
    accumulatedSeconds: 0,
    task: { id: 't1', number: 7, title: 'Задача' },
    ...overrides,
  };
}

function setup(entry: Record<string, unknown> = {}) {
  const repo = {
    findById: vi.fn().mockResolvedValue(entry),
    findByIdInTx: vi.fn().mockResolvedValue(entry),
    delete: vi.fn(),
    lockTask: vi.fn().mockResolvedValue(undefined),
    lockUserTimer: vi.fn().mockResolvedValue(undefined),
    recalcSpentMinutes: vi.fn().mockResolvedValue({ ...ROW, spentMinutes: 30 }),
    findRunningTimer: vi.fn().mockResolvedValue(null),
    findRunningTimerWithTask: vi.fn().mockResolvedValue(null),
    findRunningTimerWithTaskInTx: vi.fn().mockResolvedValue(null),
    createManual: vi
      .fn()
      .mockImplementation(async (_tx: unknown, data: Record<string, unknown>) => ({
        id: 'm1',
        ...data,
        method: 'manual',
        startedAt: null,
        endedAt: null,
        pausedAt: null,
        accumulatedSeconds: 0,
        createdAt: new Date('2026-11-30T10:00:00Z'),
      })),
    createTimer: vi.fn().mockResolvedValue({ id: 'e3' }),
    closeTimer: vi.fn().mockResolvedValue(true),
    pauseTimer: vi.fn().mockResolvedValue(true),
    resumeTimer: vi.fn().mockResolvedValue(true),
  };
  const eventBus = { emit: vi.fn() };
  const txRunner = {
    run: vi.fn((fn: (tx: unknown) => unknown) => fn(TX)),
    runRetryable: vi.fn((fn: (tx: unknown) => unknown) => fn(TX)),
  };
  const query = {
    visibleRow: vi.fn().mockResolvedValue(ROW),
    viewer: vi.fn().mockResolvedValue({
      id: 'bob',
      permissions: [],
      subordinateIds: [],
      visibleProjectIds: [],
      hiddenProjectIds: [],
    }),
  };
  const tasks = {
    numberOf: vi.fn().mockResolvedValue(7),
    findOne: vi.fn().mockResolvedValue(ROW),
  };
  const service = new TimeService(
    txRunner as never,
    eventBus as never,
    query as never,
    repo as never,
    tasks as never,
    { findRefs: vi.fn().mockResolvedValue([]) } as never,
  );
  return { service, repo, eventBus, txRunner, query, tasks };
}

describe('W3-19 / W3-20 / W3-21 / W3-22: блокировки, скрытый таймер и TOCTOU', () => {
  it('pause и resume соблюдают tasks → lockUserTimer → findRunning и закрывают таймер при потере доступа (W3-19/W3-20)', async () => {
    const runTracked = async (mode: 'pause' | 'resume', timer: ReturnType<typeof openTimer>) => {
      const order: string[] = [];
      const ctx = setup();
      ctx.repo.lockTask.mockImplementation(async () => void order.push('lockTask'));
      ctx.repo.lockUserTimer.mockImplementation(async () => void order.push('lockUserTimer'));
      ctx.repo.findRunningTimerWithTaskInTx.mockImplementation(async () => {
        order.push('findRunning');
        return timer;
      });
      await ctx.service[mode](USER);
      return order;
    };
    expect(await runTracked('pause', openTimer())).toEqual([
      'findRunning',
      'lockTask',
      'lockUserTimer',
      'findRunning',
    ]);
    expect(
      await runTracked(
        'resume',
        openTimer({ pausedAt: new Date('2026-11-30T10:05:00Z'), accumulatedSeconds: 60 }),
      ),
    ).toEqual(['findRunning', 'lockTask', 'lockUserTimer', 'findRunning']);

    // При потере доступа к задаче pause закрывает таймер с 0 мин, эмитит hidden:true и бросает 409.
    const revoked = setup();
    revoked.repo.findRunningTimerWithTaskInTx.mockResolvedValue(openTimer());
    revoked.tasks.findOne.mockResolvedValue(null);
    await expect(revoked.service.pause(USER)).rejects.toMatchObject({
      code: ErrorCode.TASK_TIMER_NOT_RUNNING,
    });
    expect(revoked.repo.closeTimer).toHaveBeenCalledWith(TX, 'e1', expect.any(Date), 0);
    expect(revoked.eventBus.emit).toHaveBeenCalledWith(
      TX,
      TASK_EVENTS.TIMER_STOPPED,
      { audience: ['bob'], entryId: 'e1', userId: 'bob', hidden: true },
      expect.anything(),
    );
  });

  it('stop при невидимой задаче закрывает таймер с 0 мин, эмитит hidden:true и после tx бросает 409 (W3-20)', async () => {
    const order: string[] = [];
    const { service, repo, eventBus, tasks } = setup();
    repo.findRunningTimer.mockResolvedValue(openTimer());
    repo.lockTask.mockImplementation(async () => {
      order.push('lockTask');
    });
    repo.lockUserTimer.mockImplementation(async () => {
      order.push('lockUserTimer');
    });
    repo.closeTimer.mockImplementation(async () => {
      order.push('closeTimer');
      return true;
    });
    tasks.findOne.mockResolvedValue(null);

    await expect(service.stop(USER)).rejects.toMatchObject({
      code: ErrorCode.TASK_TIMER_NOT_RUNNING,
    });
    expect(order).toEqual(['lockTask', 'lockUserTimer', 'closeTimer']);
    expect(repo.closeTimer).toHaveBeenCalledWith(TX, 'e1', expect.any(Date), 0);
    expect(tasks.numberOf).not.toHaveBeenCalled();
    expect(repo.recalcSpentMinutes).not.toHaveBeenCalled();
    expect(eventBus.emit).toHaveBeenCalledTimes(1);
    const payload = eventBus.emit.mock.calls[0]![2] as Record<string, unknown>;
    expect(payload).toEqual({
      audience: ['bob'],
      entryId: 'e1',
      userId: 'bob',
      hidden: true,
    });
    expect(payload.taskId).toBeUndefined();
    expect(payload.number).toBeUndefined();
  });

  it('start блокирует oldTaskId и taskId в порядке id ASC, берёт свежий projectId и не вызывает current() (W3-21)', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T10:05:00Z'));
    try {
      const locked: string[] = [];
      const { service, repo, tasks, txRunner } = setup();
      repo.findRunningTimer.mockResolvedValue(openTimer({ taskId: 't-z' }));
      repo.lockTask.mockImplementation(async (_tx: unknown, id: string) => {
        locked.push(id);
      });
      tasks.findOne.mockResolvedValue({
        ...ROW,
        id: 't-a',
        number: 99,
        title: 'Свежая',
        projectId: 'proj-fresh',
      });
      repo.createTimer.mockResolvedValue({
        id: 'e-new',
        startedAt: new Date('2026-11-30T10:05:00Z'),
        pausedAt: null,
        accumulatedSeconds: 0,
      });

      const dto = await service.start(USER, 't-a');

      expect(txRunner.runRetryable).toHaveBeenCalledTimes(1);
      expect(locked).toEqual(['t-a', 't-z']);
      expect(repo.createTimer).toHaveBeenCalledWith(
        TX,
        expect.objectContaining({ taskId: 't-a', projectId: 'proj-fresh' }),
      );
      expect(repo.findRunningTimerWithTask).not.toHaveBeenCalled();
      expect(dto).toMatchObject({
        entryId: 'e-new',
        state: 'running',
        task: { id: 't-a', number: 99, title: 'Свежая' },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('add использует runRetryable, lockTask и перечитывает свежий projectId и права в tx (W3-21)', async () => {
    const { service, repo, tasks, txRunner } = setup();
    tasks.findOne.mockResolvedValue({ ...ROW, projectId: 'proj-2' });

    await service.add(USER, 't1', { minutes: 30, date: '2026-11-29' });

    expect(txRunner.runRetryable).toHaveBeenCalledTimes(1);
    expect(repo.lockTask).toHaveBeenCalledWith(TX, 't1');
    expect(repo.createManual).toHaveBeenCalledWith(
      TX,
      expect.objectContaining({ taskId: 't1', projectId: 'proj-2', minutes: 30 }),
    );
  });

  it('remove унифицирует 404, берёт lockTask→findByIdInTx и пишет logged по свежему current (W3-22)', async () => {
    const stale = {
      id: 'e2',
      taskId: 't1',
      userId: 'bob',
      method: 'manual',
      endedAt: null,
      minutes: 10,
      date: new Date('2026-11-28T00:00:00Z'),
      comment: 'Старый',
    };
    const fresh = { ...stale, minutes: 45, comment: 'Свежий' };
    const { service, repo, eventBus, query, txRunner } = setup(stale);
    repo.findByIdInTx.mockResolvedValue(fresh);

    await service.remove(USER, 'e2');
    expect(txRunner.runRetryable).toHaveBeenCalledTimes(1);
    expect(repo.lockTask).toHaveBeenCalledWith(TX, 't1');
    expect(eventBus.emit).toHaveBeenCalledWith(
      TX,
      TASK_EVENTS.TIME_LOGGED,
      expect.objectContaining({ minutes: -45, entryMinutes: 45, comment: 'Свежий' }),
      expect.anything(),
    );

    query.visibleRow.mockRejectedValueOnce(DomainException.notFound('Task not found'));
    await expect(service.remove(USER, 'e2')).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
      message: 'Time entry not found',
    });
  });

  it('stopOpenTimersForTaskUsers соблюдает tasks→userTimer→time_entries и эмитит hidden:true (W3-20)', async () => {
    const order: string[] = [];
    const tx = {
      $executeRaw: vi.fn().mockImplementation(async (strings: TemplateStringsArray) => {
        const sql = strings.join(' ');
        order.push(sql.includes('tasks') ? 'lockTask' : 'lockUserTimer');
        return 1;
      }),
      timeEntry: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'e-open',
            userId: 'bob',
            startedAt: new Date('2026-11-30T10:00:00Z'),
            pausedAt: null,
            accumulatedSeconds: 0,
            date: new Date('2026-11-30T00:00:00Z'),
            comment: null,
          },
        ]),
        updateMany: vi.fn().mockImplementation(async () => {
          order.push('closeTimer');
          return { count: 1 };
        }),
        aggregate: vi.fn().mockResolvedValue({ _sum: { minutes: 20 } }),
      },
      task: {
        update: vi.fn().mockResolvedValue({
          ...ROW,
          assigneeId: 'alice',
          spentMinutes: 20,
          parentId: null,
        }),
      },
    };
    const eventBus = { emit: vi.fn().mockResolvedValue(undefined) };

    const res = await stopOpenTimersForTaskUsers(
      tx as never,
      { eventBus: eventBus as never, now: new Date('2026-11-30T10:20:00Z'), hidden: true },
      't1',
      ['bob'],
      'alice',
    );

    expect(res).toEqual([{ entryId: 'e-open', userId: 'bob', minutes: 20 }]);
    expect(order).toEqual(['lockTask', 'lockUserTimer', 'closeTimer']);
    expect(eventBus.emit).toHaveBeenCalledWith(
      tx,
      TASK_EVENTS.TIMER_STOPPED,
      { audience: ['bob'], entryId: 'e-open', userId: 'bob', hidden: true },
      expect.anything(),
    );
  });
});
