import { describe, expect, it, vi } from 'vitest';
import { DIRECTORY_EVENTS, PROJECT_EVENTS, TASK_EVENTS, type DomainEvent } from '@nodus/contracts';

import { TaskAccessTimerHandler } from './task-access-timer.handler.js';

const PROJECT_ID = '00000000-0000-4000-8000-000000000010';
const TASK_ID = '00000000-0000-4000-8000-000000000020';
const ENTRY_ID = '00000000-0000-4000-8000-000000000030';
const ACTOR_ID = '00000000-0000-4000-8000-000000000001';
const USER_OUTSIDE = '00000000-0000-4000-8000-000000000002';
const USER_MEMBER = '00000000-0000-4000-8000-000000000003';
const CREATOR_ID = '00000000-0000-4000-8000-000000000004';

function makeEvent(
  type: string,
  payload: Record<string, unknown>,
): DomainEvent<Record<string, unknown>> {
  return {
    id: '00000000-0000-4000-8000-000000000999',
    type,
    actorId: ACTOR_ID,
    aggregateType: 'task',
    aggregateId: TASK_ID,
    payload,
    createdAt: new Date('2026-12-24T10:00:00Z'),
  } as unknown as DomainEvent<Record<string, unknown>>;
}

function setup(opts: {
  task?: Record<string, unknown> | null;
  projectSecret?: boolean;
  projectMembers?: string[];
  openEntries?: Array<{
    id: string;
    userId: string;
    startedAt: Date;
    pausedAt: Date | null;
    accumulatedSeconds: number;
    date: Date;
    comment: string | null;
  }>;
}) {
  const openEntries = opts.openEntries ?? [
    {
      id: ENTRY_ID,
      userId: USER_OUTSIDE,
      startedAt: new Date('2026-12-24T09:50:00Z'),
      pausedAt: null,
      accumulatedSeconds: 0,
      date: new Date('2026-12-24T00:00:00Z'),
      comment: null,
    },
  ];
  const taskRecord =
    opts.task === undefined
      ? {
          id: TASK_ID,
          number: 77,
          projectId: PROJECT_ID,
          parentId: null,
          systemState: 'closed',
          confidential: false,
          deletedAt: null,
          creatorId: CREATOR_ID,
          assigneeId: USER_MEMBER,
          participants: [],
        }
      : opts.task;

  const tx = {
    $executeRaw: vi.fn().mockResolvedValue(1),
    timeEntry: {
      findMany: vi
        .fn()
        .mockImplementation(async ({ where }: { where: { userId?: { in: string[] } } }) => {
          const allow = where.userId?.in ? new Set(where.userId.in) : null;
          return openEntries.filter((e) => !allow || allow.has(e.userId));
        }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      aggregate: vi.fn().mockResolvedValue({ _sum: { minutes: 10 } }),
    },
    task: {
      update: vi.fn().mockResolvedValue({
        ...(taskRecord ?? {
          id: TASK_ID,
          number: 77,
          projectId: PROJECT_ID,
          parentId: null,
          systemState: 'closed',
          creatorId: CREATOR_ID,
          assigneeId: USER_MEMBER,
          participants: [],
        }),
        spentMinutes: 10,
      }),
    },
  };

  const txRunner = {
    run: vi.fn((fn: (t: unknown) => Promise<unknown>) => fn(tx)),
    runRetryable: vi.fn((fn: (t: unknown) => Promise<unknown>) => fn(tx)),
  };
  const eventBus = { emit: vi.fn().mockResolvedValue(undefined) };
  const timeEntries = {
    findOpenTimersByTask: vi
      .fn()
      .mockResolvedValue(openEntries.map((e) => ({ taskId: TASK_ID, userId: e.userId }))),
    findOpenTimersByProject: vi
      .fn()
      .mockResolvedValue(openEntries.map((e) => ({ taskId: TASK_ID, userId: e.userId }))),
  };
  const tasksRepo = {
    lock: vi.fn().mockResolvedValue(undefined),
    findPressRecord: vi.fn().mockResolvedValue(taskRecord),
  };
  const projects = {
    knowledgeStates: vi.fn().mockResolvedValue(
      new Map([
        [
          PROJECT_ID,
          {
            status: 'active',
            visibility: opts.projectSecret ? 'secret' : 'open',
            name: 'Проект',
          },
        ],
      ]),
    ),
    visibilityOf: vi.fn().mockResolvedValue(opts.projectSecret ? 'secret' : 'open'),
    usersWithRoles: vi.fn().mockResolvedValue(opts.projectMembers ?? [CREATOR_ID, USER_MEMBER]),
  };

  const handler = new TaskAccessTimerHandler(
    txRunner as never,
    eventBus as never,
    timeEntries as never,
    tasksRepo as never,
    projects as never,
  );
  return { handler, tx, txRunner, eventBus, timeEntries, tasksRepo, projects };
}

describe('TaskAccessTimerHandler (W3-20)', () => {
  it('PROJECT_EVENTS.PARTICIPANTS_CHANGED: закрывает таймер исключённого из секретного проекта с hidden:true', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-24T10:00:00Z'));
    try {
      const { handler, tx, eventBus, timeEntries, tasksRepo } = setup({ projectSecret: true });
      await handler.handle(
        makeEvent(PROJECT_EVENTS.PARTICIPANTS_CHANGED, {
          projectId: PROJECT_ID,
          changedUserIds: [USER_OUTSIDE],
        }),
      );

      expect(timeEntries.findOpenTimersByProject).toHaveBeenCalledWith(PROJECT_ID, [USER_OUTSIDE]);
      expect(tasksRepo.lock).toHaveBeenCalledWith(tx, TASK_ID);
      expect(tx.timeEntry.updateMany).toHaveBeenCalledWith({
        where: { id: ENTRY_ID, endedAt: null },
        data: { endedAt: new Date('2026-12-24T10:00:00Z'), minutes: 10, pausedAt: null },
      });
      expect(eventBus.emit).toHaveBeenCalledWith(
        tx,
        TASK_EVENTS.TIMER_STOPPED,
        { audience: [USER_OUTSIDE], entryId: ENTRY_ID, userId: USER_OUTSIDE, hidden: true },
        { actorId: ACTOR_ID, aggregateType: 'task', aggregateId: TASK_ID },
      );
      const stoppedPayload = eventBus.emit.mock.calls.find(
        (c) => c[1] === TASK_EVENTS.TIMER_STOPPED,
      )![2] as Record<string, unknown>;
      expect(stoppedPayload.taskId).toBeUndefined();
      expect(stoppedPayload.number).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('PROJECT_EVENTS.ROSTER_SYNCED: также проверяет и закрывает потерявшего доступ', async () => {
    const { handler, tx, timeEntries } = setup({ projectSecret: true });
    await handler.handle(
      makeEvent(PROJECT_EVENTS.ROSTER_SYNCED, {
        projectId: PROJECT_ID,
        changedUserIds: [USER_OUTSIDE],
      }),
    );
    expect(timeEntries.findOpenTimersByProject).toHaveBeenCalledWith(PROJECT_ID, [USER_OUTSIDE]);
    expect(tx.timeEntry.updateMany).toHaveBeenCalledTimes(1);
  });

  it('PROJECT_EVENTS.UPDATED: реагирует только на visibility и не гасит таймер прямого участника активной задачи', async () => {
    const { handler, tx, timeEntries } = setup({
      projectSecret: true,
      task: {
        id: TASK_ID,
        number: 77,
        projectId: PROJECT_ID,
        parentId: null,
        systemState: 'in_progress',
        confidential: false,
        deletedAt: null,
        creatorId: CREATOR_ID,
        assigneeId: USER_OUTSIDE,
        participants: [],
      },
    });

    await handler.handle(
      makeEvent(PROJECT_EVENTS.UPDATED, { projectId: PROJECT_ID, fields: ['name'] }),
    );
    expect(timeEntries.findOpenTimersByProject).not.toHaveBeenCalled();

    await handler.handle(
      makeEvent(PROJECT_EVENTS.UPDATED, { projectId: PROJECT_ID, fields: ['visibility'] }),
    );
    expect(timeEntries.findOpenTimersByProject).toHaveBeenCalledWith(PROJECT_ID);
    // Прямой участник активной задачи закрытого проекта сохраняет доступ — таймер не гасится.
    expect(tx.timeEntry.updateMany).not.toHaveBeenCalled();
  });

  it('TASK_EVENTS.UPDATED (confidential): гасит таймер не-участника, но не трогает прямого участника', async () => {
    const { handler, tx, eventBus } = setup({
      projectSecret: false,
      task: {
        id: TASK_ID,
        number: 77,
        projectId: PROJECT_ID,
        parentId: null,
        systemState: 'in_progress',
        confidential: true,
        deletedAt: null,
        creatorId: CREATOR_ID,
        assigneeId: USER_MEMBER,
        participants: [],
      },
      openEntries: [
        {
          id: ENTRY_ID,
          userId: USER_OUTSIDE,
          startedAt: new Date('2026-12-24T09:55:00Z'),
          pausedAt: null,
          accumulatedSeconds: 0,
          date: new Date('2026-12-24T00:00:00Z'),
          comment: null,
        },
        {
          id: '00000000-0000-4000-8000-000000000031',
          userId: USER_MEMBER,
          startedAt: new Date('2026-12-24T09:55:00Z'),
          pausedAt: null,
          accumulatedSeconds: 0,
          date: new Date('2026-12-24T00:00:00Z'),
          comment: null,
        },
      ],
    });

    await handler.handle(
      makeEvent(TASK_EVENTS.UPDATED, { taskId: TASK_ID, fields: ['confidential'] }),
    );

    expect(tx.timeEntry.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.timeEntry.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: ENTRY_ID, endedAt: null } }),
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      tx,
      TASK_EVENTS.TIMER_STOPPED,
      expect.objectContaining({ userId: USER_OUTSIDE, hidden: true }),
      expect.anything(),
    );
  });

  it('TASK_EVENTS.UPDATED игнорирует поля кроме projectId и confidential', async () => {
    const { handler, timeEntries } = setup({ projectSecret: true });
    await handler.handle(makeEvent(TASK_EVENTS.UPDATED, { taskId: TASK_ID, fields: ['title'] }));
    expect(timeEntries.findOpenTimersByTask).not.toHaveBeenCalled();
  });

  it('W3-09-5: DIRECTORY_EVENTS.USER_DEACTIVATED останавливает открытый таймер сотрудника с фиксацией времени (#1918)', async () => {
    const { handler, timeEntries, tx, eventBus } = setup({
      projectSecret: false,
      openEntries: [
        {
          id: ENTRY_ID,
          userId: USER_MEMBER,
          startedAt: new Date('2026-12-24T09:50:00Z'),
          pausedAt: null,
          accumulatedSeconds: 0,
          date: new Date('2026-12-24T00:00:00Z'),
          comment: null,
        },
      ],
    });
    (timeEntries as Record<string, unknown>).findOpenTimersByUser = vi
      .fn()
      .mockResolvedValue([{ id: ENTRY_ID, taskId: TASK_ID, userId: USER_MEMBER }]);

    await handler.handle(makeEvent(DIRECTORY_EVENTS.USER_DEACTIVATED, { userId: USER_MEMBER }));

    expect((timeEntries as Record<string, unknown>).findOpenTimersByUser).toHaveBeenCalledWith(
      USER_MEMBER,
    );
    expect(tx.timeEntry.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: ENTRY_ID, endedAt: null },
        data: expect.objectContaining({ pausedAt: null }),
      }),
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      tx,
      TASK_EVENTS.TIMER_STOPPED,
      expect.objectContaining({ userId: USER_MEMBER, hidden: true }),
      expect.anything(),
    );
  });
});
