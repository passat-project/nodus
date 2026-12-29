import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, TASK_EVENTS } from '@nodus/contracts';

import {
  assertTimerStageAllowed,
  stopOpenTimersOnLeaveActive,
  workflowHasActiveStage,
} from './timer-stage-policy.js';

describe('assertTimerStageAllowed и workflowHasActiveStage (#1974)', () => {
  it('разрешает старт таймера в статусе active без лишних запросов к workflowStage', async () => {
    const findFirst = vi.fn();
    const tx = { workflowStage: { findFirst } } as never;
    await expect(
      assertTimerStageAllowed(tx, { systemState: 'active', workflowId: 'wf-1' }),
    ).resolves.toBeUndefined();
    expect(findFirst).not.toHaveBeenCalled();
  });

  it('всегда запрещает живой таймер в статусах done и closed (409 TASK_TIMER_STAGE_NOT_ACTIVE)', async () => {
    const tx = { workflowStage: { findFirst: vi.fn().mockResolvedValue(null) } } as never;
    await expect(
      assertTimerStageAllowed(tx, { systemState: 'done', workflowId: 'wf-1' }),
    ).rejects.toMatchObject({ code: ErrorCode.TASK_TIMER_STAGE_NOT_ACTIVE });
    await expect(
      assertTimerStageAllowed(tx, { systemState: 'closed', workflowId: 'wf-1' }),
    ).rejects.toMatchObject({ code: ErrorCode.TASK_TIMER_STAGE_NOT_ACTIVE });
  });

  it('запрещает старт в backlog/paused, если в маршруте есть неархивная стадия active', async () => {
    const findFirst = vi.fn().mockResolvedValue({ id: 'stage-active' });
    const tx = { workflowStage: { findFirst } } as never;
    await expect(
      assertTimerStageAllowed(tx, { systemState: 'backlog', workflowId: 'wf-1' }),
    ).rejects.toMatchObject({ code: ErrorCode.TASK_TIMER_STAGE_NOT_ACTIVE });
    await expect(
      assertTimerStageAllowed(tx, { systemState: 'paused', workflowId: 'wf-1' }),
    ).rejects.toMatchObject({ code: ErrorCode.TASK_TIMER_STAGE_NOT_ACTIVE });
    expect(findFirst).toHaveBeenCalledWith({
      where: { workflowId: 'wf-1', systemState: 'active', archivedAt: null },
      select: { id: true },
    });
  });

  it('разрешает таймер в backlog/paused, если в маршруте вообще нет стадии active', async () => {
    const findFirst = vi.fn().mockResolvedValue(null);
    const tx = { workflowStage: { findFirst } } as never;
    await expect(
      assertTimerStageAllowed(tx, { systemState: 'backlog', workflowId: 'wf-no-active' }),
    ).resolves.toBeUndefined();
    await expect(workflowHasActiveStage(tx, 'wf-no-active')).resolves.toBe(false);
  });
});

describe('stopOpenTimersOnLeaveActive (#1974)', () => {
  function makeTx(openUserIds: string[]) {
    const now = new Date('2026-12-28T10:00:00Z');
    const openRows = openUserIds.map((userId, index) => ({
      id: `entry-${index + 1}`,
      userId,
      startedAt: new Date(now.getTime() - 10 * 60_000),
      pausedAt: null,
      accumulatedSeconds: 0,
      date: new Date('2026-12-28T00:00:00Z'),
      comment: null,
    }));
    return {
      $executeRaw: vi.fn().mockResolvedValue(1),
      timeEntry: {
        findMany: vi.fn().mockImplementation((args: { where?: { userId?: { in?: string[] } } }) => {
          const filterIds = args?.where?.userId?.in;
          if (!filterIds) return Promise.resolve(openRows.map((r) => ({ userId: r.userId })));
          return Promise.resolve(openRows.filter((r) => filterIds.includes(r.userId)));
        }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        aggregate: vi.fn().mockResolvedValue({ _sum: { minutes: 10 } }),
      },
      task: {
        update: vi.fn().mockResolvedValue({
          id: 'task-1',
          number: 42,
          projectId: 'proj-1',
          systemState: 'closed',
          creatorId: 'u-creator',
          assigneeId: 'u-member',
          participants: [],
          spentMinutes: 10,
          parentId: null,
        }),
      },
    };
  }

  it('не трогает таймеры, если задача остаётся в active или движется backlog → paused', async () => {
    const tx = makeTx(['u1']);
    const eventBus = { emit: vi.fn() };
    await stopOpenTimersOnLeaveActive(
      tx as never,
      { eventBus: eventBus as never },
      { id: 'task-1', systemState: 'backlog' },
      'active',
      'u1',
    );
    await stopOpenTimersOnLeaveActive(
      tx as never,
      { eventBus: eventBus as never },
      { id: 'task-1', systemState: 'backlog' },
      'paused',
      'u1',
    );
    expect(tx.timeEntry.findMany).not.toHaveBeenCalled();
    expect(eventBus.emit).not.toHaveBeenCalled();
  });

  it('останавливает и сохраняет открытые таймеры при уходе задачи из active в paused/done', async () => {
    const tx = makeTx(['u-assignee']);
    const eventBus = { emit: vi.fn() };
    await stopOpenTimersOnLeaveActive(
      tx as never,
      { eventBus: eventBus as never },
      { id: 'task-1', systemState: 'active' },
      'paused',
      'u-assignee',
    );
    expect(tx.timeEntry.updateMany).toHaveBeenCalledTimes(1);
    expect(eventBus.emit).toHaveBeenCalledWith(
      tx,
      TASK_EVENTS.TIMER_STOPPED,
      expect.objectContaining({
        taskId: 'task-1',
        number: 42,
        audience: ['u-assignee'],
        userId: 'u-assignee',
      }),
      expect.anything(),
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      tx,
      TASK_EVENTS.TIME_LOGGED,
      expect.objectContaining({ taskId: 'task-1', userId: 'u-assignee', method: 'timer' }),
      expect.anything(),
    );
  });

  it('при закрытии задачи в секретном проекте шлёт hidden:true внешним и обычный стоп участникам проекта', async () => {
    const tx = makeTx(['u-external', 'u-member']);
    const eventBus = { emit: vi.fn() };
    const projects = {
      visibilityOf: vi.fn().mockResolvedValue('secret'),
      usersWithRoles: vi.fn().mockResolvedValue(['u-member']),
      isMember: vi.fn().mockResolvedValue(true),
    };
    await stopOpenTimersOnLeaveActive(
      tx as never,
      { eventBus: eventBus as never, projects: projects as never },
      { id: 'task-1', projectId: 'proj-1', systemState: 'active' },
      'closed',
      'u-creator',
    );
    const stoppedCalls = eventBus.emit.mock.calls.filter(
      (call) => call[1] === TASK_EVENTS.TIMER_STOPPED,
    );
    expect(stoppedCalls).toHaveLength(2);
    expect(stoppedCalls[0]?.[2]).toMatchObject({ userId: 'u-external', hidden: true });
    expect(stoppedCalls[1]?.[2]).toMatchObject({
      userId: 'u-member',
      taskId: 'task-1',
      number: 42,
    });
    expect(stoppedCalls[1]?.[2]).not.toHaveProperty('hidden');
  });

  it('fail-closed: при projectId и отсутствующем ProjectReader скрывает метаданные при закрытии (#1974)', async () => {
    const tx = makeTx(['u-user']);
    const eventBus = { emit: vi.fn() };
    await stopOpenTimersOnLeaveActive(
      tx as never,
      { eventBus: eventBus as never },
      { id: 'task-1', projectId: 'proj-1', systemState: 'active', assigneeId: 'u-user' },
      'closed',
      'u-creator',
    );
    const stoppedCalls = eventBus.emit.mock.calls.filter(
      (call) => call[1] === TASK_EVENTS.TIMER_STOPPED,
    );
    expect(stoppedCalls).toHaveLength(1);
    expect(stoppedCalls[0]?.[2]).toMatchObject({ userId: 'u-user', hidden: true });
  });

  it('скрывает метаданные при confidential:true и при active→paused для потерявшего доступ в секретном проекте (#1974)', async () => {
    const tx = makeTx(['u-lost', 'u-assignee']);
    const eventBus = { emit: vi.fn() };
    const projects = {
      visibilityOf: vi.fn().mockResolvedValue('secret'),
      usersWithRoles: vi.fn().mockResolvedValue([]),
      isMember: vi.fn().mockResolvedValue(false),
    };
    await stopOpenTimersOnLeaveActive(
      tx as never,
      { eventBus: eventBus as never, projects: projects as never },
      {
        id: 'task-1',
        projectId: 'proj-secret',
        systemState: 'active',
        confidential: true,
        creatorId: 'u-creator',
        assigneeId: 'u-assignee',
        participants: [],
      },
      'paused',
      'u-creator',
    );
    const stoppedCalls = eventBus.emit.mock.calls.filter(
      (call) => call[1] === TASK_EVENTS.TIMER_STOPPED,
    );
    expect(stoppedCalls).toHaveLength(2);
    expect(stoppedCalls.find((c) => c[2]?.userId === 'u-lost')?.[2]).toMatchObject({
      hidden: true,
    });
    expect(stoppedCalls.find((c) => c[2]?.userId === 'u-assignee')?.[2]).not.toHaveProperty(
      'hidden',
    );
  });
});
