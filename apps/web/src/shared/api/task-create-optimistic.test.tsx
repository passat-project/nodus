// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TaskBranch, TaskDetail } from '@nodus/contracts';

import { useSocketStatusStore } from '../socket/socket-status-store.js';
import { resetRecentInvalidations, wasInvalidatedRecently } from './task-invalidate.js';
import { useCreateTask } from './task-create.js';
import { isTempTaskId } from './task-subtask-optimistic.js';
import { tasksKeys } from './tasks-keys.js';

/** Тесты оптимистичного создания подзадач в `useCreateTask` (I4, #1892). */

function wrapper(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(QueryClientProvider, { client }, children);
  };
}

/** Создаёт тестовый объект `TaskDetail` родительской задачи. */
function makeParentDetail(id: string, number: number, title: string): TaskDetail {
  return {
    id,
    number,
    title,
    type: { id: 't-type', code: 'task', name: 'Задача' },
    stage: { id: 'st-1', name: 'В работе', color: 'neutral', systemState: 'active', order: 1 },
    creator: { id: 'u-1', displayName: 'Автор', avatarUrl: null },
    subtasks: [],
  } as unknown as TaskDetail;
}

/** Создаёт тестовое дерево `TaskBranch` с пустым списком детей. */
function makeEmptyBranch(id: string): TaskBranch {
  return {
    root: {
      id,
      number: 10,
      title: 'Родитель',
      hidden: false,
      stageName: 'В работе',
      stageColor: 'neutral',
      systemState: 'active',
      children: [],
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  useSocketStatusStore.getState().setConnected(false);
  resetRecentInvalidations();
});

describe('useCreateTask — оптимистичное создание подзадач (#1892)', () => {
  it('оптимистично добавляет подзадачу в branch и detail на Enter (0 мс) и заменяет реальной после 201', async () => {
    let resolvePost!: (res: Response) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            resolvePost = resolve;
          }),
      ),
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const branchKey = tasksKeys.branch('root-1');
    const detailKey = tasksKeys.detail('root-1');
    client.setQueryData<TaskBranch>(branchKey, makeEmptyBranch('root-1'));
    client.setQueryData<TaskDetail>(detailKey, makeParentDetail('root-1', 10, 'Родитель'));

    const { result } = renderHook(() => useCreateTask(), { wrapper: wrapper(client) });
    act(() => result.current.mutate({ title: 'Мгновенная', parentId: 'root-1' }));

    await waitFor(() => {
      const branch = client.getQueryData<TaskBranch>(branchKey);
      expect(branch?.root.children).toHaveLength(1);
      expect(isTempTaskId(branch!.root.children[0]!.id)).toBe(true);
    });
    const detailBefore = client.getQueryData<TaskDetail>(detailKey)!;
    expect(detailBefore.subtasks).toHaveLength(1);
    expect(isTempTaskId(detailBefore.subtasks[0]!.id)).toBe(true);

    await act(async () => {
      resolvePost(
        new Response(
          JSON.stringify({
            id: 'real-99',
            number: 99,
            title: 'Мгновенная',
            parentId: 'root-1',
            stage: {
              id: 'st-0',
              name: 'Новая',
              color: 'neutral',
              systemState: 'backlog',
              order: 0,
            },
          }),
          { status: 201, headers: { 'content-type': 'application/json' } },
        ),
      );
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    const branchAfter = client.getQueryData<TaskBranch>(branchKey)!;
    expect(branchAfter.root.children).toHaveLength(1);
    expect(branchAfter.root.children[0]).toMatchObject({ id: 'real-99', number: 99 });
    expect(client.getQueryData<TaskDetail>(detailKey)!.subtasks[0]).toMatchObject({
      id: 'real-99',
      number: 99,
    });
    expect(wasInvalidatedRecently(tasksKeys.branchAll())).toBe(true);
  });

  it('при ошибке 422 точечно откатывает только упавшую подзадачу, не трогая параллельно созданную', async () => {
    const pending: Array<(res: Response) => void> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            pending.push(resolve);
          }),
      ),
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const branchKey = tasksKeys.branch('root-1');
    client.setQueryData<TaskBranch>(branchKey, makeEmptyBranch('root-1'));

    const { result: m1 } = renderHook(() => useCreateTask(), { wrapper: wrapper(client) });
    const { result: m2 } = renderHook(() => useCreateTask(), { wrapper: wrapper(client) });

    act(() => {
      m1.current.mutate({ title: 'Первая-упадёт', parentId: 'root-1' });
      m2.current.mutate({ title: 'Вторая-успех', parentId: 'root-1' });
    });

    await waitFor(() => {
      expect(client.getQueryData<TaskBranch>(branchKey)?.root.children).toHaveLength(2);
    });

    await act(async () => {
      pending[0]!(
        new Response(
          JSON.stringify({ code: 'PROCESS_TYPE_FIELDS_REQUIRED', message: 'Обязательные поля' }),
          { status: 422, headers: { 'content-type': 'application/json' } },
        ),
      );
      pending[1]!(
        new Response(
          JSON.stringify({
            id: 'real-2',
            number: 102,
            title: 'Вторая-успех',
            parentId: 'root-1',
            stage: {
              id: 'st-0',
              name: 'Новая',
              color: 'neutral',
              systemState: 'backlog',
              order: 0,
            },
          }),
          { status: 201, headers: { 'content-type': 'application/json' } },
        ),
      );
    });

    await waitFor(() => expect(m2.current.isSuccess).toBe(true));
    expect(client.getQueryData<TaskBranch>(branchKey)!.root.children.map((c) => c.id)).toEqual([
      'real-2',
    ]);
  });

  it('параллельное создание у двух разных родителей A и B не теряет гейты/detail(A) и гасит WS-эхо', async () => {
    const pending = new Map<string, (res: Response) => void>();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_input: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((resolve) => {
            const parsed = JSON.parse(String(init?.body ?? '{}')) as { parentId?: string };
            if (parsed.parentId) pending.set(parsed.parentId, resolve);
          }),
      ),
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(tasksKeys.detail('parent-a'), makeParentDetail('parent-a', 1, 'A'));
    client.setQueryData(tasksKeys.transitions('parent-a'), []);
    client.setQueryData(tasksKeys.actions('parent-a'), []);

    const { result: mA } = renderHook(() => useCreateTask(), { wrapper: wrapper(client) });
    const { result: mB } = renderHook(() => useCreateTask(), { wrapper: wrapper(client) });

    act(() => {
      mA.current.mutate({ title: 'К родителю A', parentId: 'parent-a' });
      mB.current.mutate({ title: 'К родителю B', parentId: 'parent-b' });
    });

    await waitFor(() => expect(pending.size).toBe(2));

    await act(async () => {
      pending.get('parent-a')!(
        new Response(
          JSON.stringify({
            id: 'sub-a',
            number: 201,
            title: 'К родителю A',
            parentId: 'parent-a',
            stage: {
              id: 'st-0',
              name: 'Новая',
              color: 'neutral',
              systemState: 'backlog',
              order: 0,
            },
          }),
          { status: 201, headers: { 'content-type': 'application/json' } },
        ),
      );
    });
    await waitFor(() => expect(mA.current.isSuccess).toBe(true));

    expect(wasInvalidatedRecently(tasksKeys.detail('parent-a'))).toBe(true);
    expect(wasInvalidatedRecently(tasksKeys.branchAll())).toBe(true);
    expect(client.getQueryState(tasksKeys.detail('parent-a'))?.isInvalidated).toBe(true);
    expect(client.getQueryState(tasksKeys.transitions('parent-a'))?.isInvalidated).toBe(true);
    expect(client.getQueryState(tasksKeys.actions('parent-a'))?.isInvalidated).toBe(true);

    await act(async () => {
      pending.get('parent-b')!(
        new Response(
          JSON.stringify({
            id: 'sub-b',
            number: 202,
            title: 'К родителю B',
            parentId: 'parent-b',
            stage: {
              id: 'st-0',
              name: 'Новая',
              color: 'neutral',
              systemState: 'backlog',
              order: 0,
            },
          }),
          { status: 201, headers: { 'content-type': 'application/json' } },
        ),
      );
    });
    await waitFor(() => expect(mB.current.isSuccess).toBe(true));
  });
});
