import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TASK_EVENTS } from '@nodus/contracts';

import { TaskNotificationWriter } from './task-events.handler.js';

/** Unit-тесты автогашения устаревших уведомлений по задачам при закрытии и переносе срока (#2021). */
describe('TaskNotificationWriter: автогашение устаревших уведомлений (#2021)', () => {
  const TASK_ID = '00000000-0000-4000-8000-000000000041';
  const ASSIGNEE = '00000000-0000-4000-8000-000000000011';
  const CREATOR = '00000000-0000-4000-8000-000000000012';

  const repo = { createFromEvent: vi.fn(async () => []) };
  const txRunner = { run: vi.fn((cb: (tx: string) => unknown) => cb('TX')) };
  const eventBus = { emit: vi.fn(async () => undefined) };
  const featureFlags = { isEnabled: vi.fn(async () => true) };
  const notifications = {
    shouldDeliver: vi.fn(async () => true),
    shouldDeliverBatch: vi.fn(async (items: ReadonlyArray<unknown>) => items.map(() => true)),
    markReadBySourceKinds: vi.fn(async () => 2),
  };

  let writer: TaskNotificationWriter;

  beforeEach(() => {
    vi.clearAllMocks();
    writer = new TaskNotificationWriter(
      repo as never,
      txRunner as never,
      eventBus as never,
      featureFlags as never,
      notifications as never,
    );
  });

  it('гасит незакрытые рабочие уведомления и просрочки при переходе задачи в финал', async () => {
    await writer.write({
      id: 'ev-1',
      type: TASK_EVENTS.STAGE_CHANGED,
      actorId: ASSIGNEE,
      aggregateType: 'task',
      aggregateId: TASK_ID,
      createdAt: new Date().toISOString(),
      payload: {
        taskId: TASK_ID,
        title: 'Сдать раздел КР',
        fromState: 'active',
        toState: 'closed',
        toStageOutcome: 'completed',
        assigneeId: ASSIGNEE,
        creatorId: CREATOR,
      },
    });

    expect(notifications.markReadBySourceKinds).toHaveBeenCalledTimes(1);
    expect(notifications.markReadBySourceKinds).toHaveBeenCalledWith(
      'task',
      TASK_ID,
      expect.arrayContaining([
        'action.deadline',
        'task.deadline_soon',
        'action.assignment',
        'task.awaiting_approval',
        'task.stage_action',
      ]),
      'TX',
    );
  });

  it('не гасит уведомления при фоновой миграции маршрута (cause=workflow_migration)', async () => {
    await writer.write({
      id: 'ev-2',
      type: TASK_EVENTS.STAGE_CHANGED,
      actorId: null,
      aggregateType: 'task',
      aggregateId: TASK_ID,
      createdAt: new Date().toISOString(),
      payload: {
        taskId: TASK_ID,
        cause: 'workflow_migration',
        fromState: 'active',
        toState: 'closed',
      },
    });

    expect(notifications.markReadBySourceKinds).not.toHaveBeenCalled();
  });

  it('гасит старые просрочки и напоминания при переносе срока задачи на будущее или снятии срока', async () => {
    const future = new Date(Date.now() + 72 * 3600 * 1000).toISOString();
    await writer.write({
      id: 'ev-3',
      type: TASK_EVENTS.UPDATED,
      actorId: CREATOR,
      aggregateType: 'task',
      aggregateId: TASK_ID,
      createdAt: new Date().toISOString(),
      payload: {
        taskId: TASK_ID,
        title: 'Сдать раздел КР',
        deadlineChanged: true,
        deadline: future,
        assigneeId: ASSIGNEE,
        creatorId: CREATOR,
      },
    });

    expect(notifications.markReadBySourceKinds).toHaveBeenCalledWith(
      'task',
      TASK_ID,
      ['action.deadline', 'task.deadline_soon'],
      'TX',
    );

    vi.clearAllMocks();
    await writer.write({
      id: 'ev-4',
      type: TASK_EVENTS.UPDATED,
      actorId: CREATOR,
      aggregateType: 'task',
      aggregateId: TASK_ID,
      createdAt: new Date().toISOString(),
      payload: {
        taskId: TASK_ID,
        deadlineChanged: true,
        deadline: null,
        assigneeId: ASSIGNEE,
        creatorId: CREATOR,
      },
    });
    expect(notifications.markReadBySourceKinds).toHaveBeenCalledWith(
      'task',
      TASK_ID,
      ['action.deadline', 'task.deadline_soon'],
      'TX',
    );
  });

  it('не гасит просрочку, если перенесённый срок всё ещё в прошлом', async () => {
    const past = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    await writer.write({
      id: 'ev-5',
      type: TASK_EVENTS.UPDATED,
      actorId: CREATOR,
      aggregateType: 'task',
      aggregateId: TASK_ID,
      createdAt: new Date().toISOString(),
      payload: {
        taskId: TASK_ID,
        deadlineChanged: true,
        deadline: past,
        assigneeId: ASSIGNEE,
        creatorId: CREATOR,
      },
    });

    expect(notifications.markReadBySourceKinds).not.toHaveBeenCalled();
  });
});
