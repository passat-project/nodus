import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import type { QueryClient } from '@tanstack/react-query';
import { TASK_EVENTS, WORKFLOW_EVENTS } from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';
import { setClientTabIdForTests } from '../api/client-tab-id.js';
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
    setClientTabIdForTests(null);
  });

  it('событие асинхронного правила автоматизации (via) не гасится echo-batcher у инициатора', async () => {
    const { qc, invalidated, cancelled } = makeQueryClient();
    const invalidator = createRealtimeInvalidator(qc);
    const taskId = 'task-auto-1';
    stampRecentInvalidation(tasksKeys.detail(taskId));
    stampRecentInvalidation(tasksKeys.transitions(taskId));
    stampRecentInvalidation(tasksKeys.actions(taskId));

    invalidator.handle({
      type: TASK_EVENTS.STAGE_CHANGED,
      actorId: 'user-me',
      seq: 1,
      ts: new Date().toISOString(),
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
      type: WORKFLOW_EVENTS.PUBLISHED,
      actorId: 'user-other',
      seq: 2,
      ts: new Date().toISOString(),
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
      type: TASK_EVENTS.UPDATED,
      actorId: 'user-other',
      seq: 3,
      ts: new Date().toISOString(),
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
      type: TASK_EVENTS.TYPE_CHANGED,
      actorId: 'user-other',
      seq: 4,
      ts: new Date().toISOString(),
      payload: { taskId: 'task-3', number: 3, projectId: 'proj-1' },
    });
    invalidator.flush();
    await vi.runAllTimersAsync();

    expect(invalidated).toContainEqual(projectsKeys.structures());
  });

  it('ATTACHMENT_ADDED/REMOVED/UPDATED и UPDATED offscreen-родителя обновляют затронутые колонки канбана (#1901)', async () => {
    const colTask = [...tasksKeys.kanban('board:all_mine'), 'column', 'system:active'] as const;
    const colChild = [...tasksKeys.kanban('board:all_mine'), 'column', 'system:review'] as const;
    const colOther = [...tasksKeys.kanban('board:all_mine'), 'column', 'system:done'] as const;
    const invalidated: unknown[][] = [];
    const qc = {
      invalidateQueries: vi.fn(async ({ queryKey }: { queryKey: unknown[] }) => {
        invalidated.push(queryKey);
      }),
      cancelQueries: vi.fn(async () => {}),
      removeQueries: vi.fn(),
      getQueryCache: () => ({
        findAll: () => [
          { queryKey: colTask, state: { data: { items: [{ id: 't-att', parentId: null }] } } },
          {
            queryKey: colChild,
            state: { data: { items: [{ id: 't-child', parentId: 't-parent-off' }] } },
          },
          { queryKey: colOther, state: { data: { items: [{ id: 't-other', parentId: null }] } } },
        ],
      }),
    } as unknown as QueryClient;

    const invalidator = createRealtimeInvalidator(qc);
    invalidator.handle({
      type: TASK_EVENTS.ATTACHMENT_ADDED,
      actorId: 'user-other',
      seq: 10,
      ts: new Date().toISOString(),
      payload: { taskId: 't-att' },
    });
    invalidator.handle({
      type: TASK_EVENTS.UPDATED,
      actorId: 'user-other',
      seq: 11,
      ts: new Date().toISOString(),
      payload: { taskId: 't-parent-off', fields: ['title'] },
    });
    invalidator.flush();
    await vi.runAllTimersAsync();

    expect(invalidated).toContainEqual(colTask);
    expect(invalidated).toContainEqual(colChild);
    expect(invalidated).not.toContainEqual(colOther);
  });

  it('две вкладки одного пользователя (#1967): эхо своей вкладки гасится, а правка из второй вкладки обновляет задачу', async () => {
    setClientTabIdForTests('tab-first-1111');
    const { qc, invalidated } = makeQueryClient();
    const invalidator = createRealtimeInvalidator(qc);
    const taskId = 'task-two-tabs';
    stampRecentInvalidation(tasksKeys.detail(taskId));

    // Своё эхо из той же вкладки в окне 2с — гасится (нет лишнего refetch).
    invalidator.handle({
      type: TASK_EVENTS.UPDATED,
      actorId: 'user-me',
      originTabId: 'tab-first-1111',
      seq: 20,
      ts: new Date().toISOString(),
      payload: { taskId, fields: ['title'] },
    });
    invalidator.flush();
    await vi.runAllTimersAsync();
    expect(invalidated).not.toContainEqual(tasksKeys.detail(taskId));

    // Правка того же пользователя во ВТОРОЙ вкладке в те же < 2с — НЕ гасится!
    invalidator.handle({
      type: TASK_EVENTS.UPDATED,
      actorId: 'user-me',
      originTabId: 'tab-second-2222',
      seq: 21,
      ts: new Date().toISOString(),
      payload: { taskId, fields: ['title'] },
    });
    invalidator.flush();
    await vi.runAllTimersAsync();
    expect(invalidated).toContainEqual(tasksKeys.detail(taskId));
  });

  it('гонка двух вкладок (#1967): если refetch detail ещё в полёте (isFetching > 0), внешнее событие отменяет его перед invalidate', async () => {
    setClientTabIdForTests('tab-first-1111');
    const { qc, invalidated, cancelled } = makeQueryClient();
    (qc as unknown as { isFetching: ReturnType<typeof vi.fn> }).isFetching = vi.fn(() => 1);
    const invalidator = createRealtimeInvalidator(qc);
    const taskId = 'task-race-1';
    stampRecentInvalidation(tasksKeys.detail(taskId));

    invalidator.handle({
      type: TASK_EVENTS.UPDATED,
      actorId: 'user-me',
      originTabId: 'tab-second-2222',
      seq: 22,
      ts: new Date().toISOString(),
      payload: { taskId, fields: ['title'] },
    });
    invalidator.flush();
    await vi.runAllTimersAsync();

    expect(cancelled).toContainEqual(tasksKeys.detail(taskId));
    expect(invalidated).toContainEqual(tasksKeys.detail(taskId));
  });
});
