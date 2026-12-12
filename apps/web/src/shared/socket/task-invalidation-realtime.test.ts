import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import type { QueryClient } from '@tanstack/react-query';
import { TASK_EVENTS, WORKFLOW_EVENTS } from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';
import { projectsKeys } from '../api/projects-list.js';
import { resetRecentInvalidations, stampRecentInvalidation } from '../api/task-invalidate.js';
import { tasksKeys } from '../api/tasks-keys.js';
import { createRealtimeInvalidator } from './socket-invalidation.js';

/** Минимальный QueryClient-двойник для проверки realtime-инвалидаций (#1452). */
function makeQueryClient() {
  const invalidated: unknown[][] = [];
  const removed: unknown[][] = [];
  const cancelled: unknown[][] = [];
  const qc = {
    invalidateQueries: vi.fn(async ({ queryKey }: { queryKey: unknown[] }) => {
      invalidated.push(queryKey);
    }),
    cancelQueries: vi.fn(async ({ queryKey }: { queryKey: unknown[] }) => {
      cancelled.push(queryKey);
    }),
    removeQueries: vi.fn(({ queryKey }: { queryKey: unknown[] }) => {
      removed.push(queryKey);
    }),
    getQueryCache: () => ({ findAll: () => [] }),
  } as unknown as QueryClient;
  return { qc, invalidated, removed, cancelled };
}

describe('Realtime-инвалидация задач, правил автоматизации и маршрутов (#1452)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetRecentInvalidations();
    useAuthStore.setState({ user: { id: 'user-me' } as never });
  });

  afterEach(() => {
    vi.useRealTimers();
    resetRecentInvalidations();
  });

  it('событие асинхронного правила автоматизации (via) не гасится echo-batcher у инициатора', async () => {
    const { qc, invalidated, cancelled } = makeQueryClient();
    const invalidator = createRealtimeInvalidator(qc);
    const taskId = 'task-auto-1';
    stampRecentInvalidation(tasksKeys.detail(taskId));
    stampRecentInvalidation(tasksKeys.transitions(taskId));
    stampRecentInvalidation(tasksKeys.actions(taskId));

    invalidator.handle({
      id: 'ev-1',
      type: TASK_EVENTS.STAGE_CHANGED,
      actorId: 'user-me',
      occurredAt: new Date().toISOString(),
      payload: {
        taskId,
        number: 42,
        fromStageId: 'st-1',
        toStageId: 'st-2',
        fromState: 'active',
        toState: 'done',
        automation: true,
        via: { kind: 'rule', ruleId: 'rule-1' },
      },
    });
    invalidator.flush();
    await vi.runAllTimersAsync();

    expect(cancelled).toContainEqual(tasksKeys.detail(taskId));
    expect(invalidated).toContainEqual(tasksKeys.detail(taskId));
    expect(invalidated).toContainEqual(tasksKeys.transitions(taskId));
    expect(invalidated).toContainEqual(tasksKeys.actions(taskId));
    expect(invalidated).toContainEqual(tasksKeys.history(taskId));
  });

  it('workflow.published обновляет открытый канбан и очищает кэш card-more-actions', async () => {
    const { qc, invalidated, removed } = makeQueryClient();
    const invalidator = createRealtimeInvalidator(qc);

    invalidator.handle({
      id: 'ev-2',
      type: WORKFLOW_EVENTS.PUBLISHED,
      actorId: 'user-other',
      occurredAt: new Date().toISOString(),
      payload: { workflowId: 'wf-1' },
    });
    invalidator.flush();
    await vi.runAllTimersAsync();

    expect(invalidated).toContainEqual(tasksKeys.kanbanAll());
    expect(removed).toContainEqual(['tasks', 'card-more-actions']);
  });

  it('task.updated обновляет actions и history, а stageOrder не перечитывает structures', async () => {
    const { qc, invalidated } = makeQueryClient();
    const invalidator = createRealtimeInvalidator(qc);

    invalidator.handle({
      id: 'ev-3',
      type: TASK_EVENTS.UPDATED,
      actorId: 'user-other',
      occurredAt: new Date().toISOString(),
      payload: { taskId: 'task-2', number: 2, fields: ['stageOrder'] },
    });
    invalidator.flush();
    await vi.runAllTimersAsync();

    expect(invalidated).toContainEqual(tasksKeys.actions('task-2'));
    expect(invalidated).toContainEqual(tasksKeys.history('task-2'));
    expect(invalidated).not.toContainEqual(projectsKeys.structures());
  });

  it('task.type_changed перечитывает дерево структуры проекта', async () => {
    const { qc, invalidated } = makeQueryClient();
    const invalidator = createRealtimeInvalidator(qc);

    invalidator.handle({
      id: 'ev-4',
      type: TASK_EVENTS.TYPE_CHANGED,
      actorId: 'user-other',
      occurredAt: new Date().toISOString(),
      payload: { taskId: 'task-3', number: 3, projectId: 'proj-1' },
    });
    invalidator.flush();
    await vi.runAllTimersAsync();

    expect(invalidated).toContainEqual(projectsKeys.structures());
  });
});
