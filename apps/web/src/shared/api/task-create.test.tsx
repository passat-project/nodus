// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { NO_PROJECT_SPACE_ID, type TaskBranch, type TaskDetail } from '@nodus/contracts';

import { chatKeys } from '../chat/chat-keys.js';
import { useSocketStatusStore } from '../socket/socket-status-store.js';
import { resetRecentInvalidations, wasInvalidatedRecently } from './task-invalidate.js';
import { useCreateTask } from './task-create.js';
import { isTempTaskId } from './task-subtask-optimistic.js';
import { tasksKeys } from './tasks-keys.js';
import { useAssigneeTasks, userRelationsKeys } from './user-relations.js';

/** #1036: создание задачи обязано помечать устаревшими списки «от человека» —
 *  вкладку и счётчик карточки сотрудника, включая search-ветку. */

function wrapper(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(QueryClientProvider, { client }, children);
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  useSocketStatusStore.getState().setConnected(false);
  resetRecentInvalidations();
});

describe('useCreateTask — инвалидация вкладки карточки сотрудника (#1036)', () => {
  it('после создания ветка tasks/assignee (с поиском) помечается устаревшей', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ id: 't-1', title: 'Новая' }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const canonical = userRelationsKeys.tasks('u-1');
    const searched = userRelationsKeys.tasks('u-1', 'Новая');
    client.setQueryData(canonical, { items: [], nextCursor: null });
    client.setQueryData(searched, { items: [], nextCursor: null });

    const { result } = renderHook(() => useCreateTask(), { wrapper: wrapper(client) });
    act(() => result.current.mutate({ title: 'Новая', assigneeId: 'u-1' }));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(client.getQueryState(canonical)?.isInvalidated).toBe(true);
    expect(client.getQueryState(searched)?.isInvalidated).toBe(true);
  });

  it('журнал вкладки перечитывается после создания без ремаунта', async () => {
    let created = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === 'POST' && url.endsWith('/tasks')) {
          created = true;
          return new Response(JSON.stringify({ id: 't-1', title: 'Новая' }), {
            status: 201,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (url.includes('/tasks?assigneeId=')) {
          return new Response(
            JSON.stringify({
              items: created ? [{ id: 't-1', title: 'Новая' }] : [],
              nextCursor: null,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({}), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const { result } = renderHook(
      () => ({ list: useAssigneeTasks('u-1'), create: useCreateTask() }),
      { wrapper: wrapper(client) },
    );
    await waitFor(() => expect(result.current.list.isSuccess).toBe(true));
    expect(result.current.list.data?.items).toHaveLength(0);

    act(() => result.current.create.mutate({ title: 'Новая', assigneeId: 'u-1' }));
    await waitFor(() => expect(result.current.list.data?.items).toHaveLength(1));
  });

  it('при отключённом WS обновляет кэш пространства проекта/«Без проекта», а при живом WS не гасит chat.conversation_created (#1585)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ id: 't-2', title: 'В проект', project: null }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const spaceListKey = chatKeys.projectConversations(NO_PROJECT_SPACE_ID, 'task');
    client.setQueryData(spaceListKey, {
      pages: [{ items: [], nextCursor: null }],
      pageParams: [null],
    });

    // 1. Оффлайн / mock: кэш «Без проекта → Задачи» помечается устаревшим сразу после создания.
    useSocketStatusStore.getState().setConnected(false);
    const { result } = renderHook(() => useCreateTask(), { wrapper: wrapper(client) });
    act(() => result.current.mutate({ title: 'В без проекта' }));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(client.getQueryState(spaceListKey)?.isInvalidated).toBe(true);

    // 2. Живой WS: не ставим recent-метку до прилёта WS `chat.conversation_created`.
    resetRecentInvalidations();
    const p1Prefix = chatKeys.projectConversationsPrefix('p-1');
    const p1List = chatKeys.projectConversations('p-1', 'task');
    client.setQueryData(p1List, { pages: [{ items: [], nextCursor: null }], pageParams: [null] });
    useSocketStatusStore.getState().setConnected(true);
    act(() => result.current.mutate({ title: 'В проект', projectId: 'p-1' }));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(wasInvalidatedRecently(p1Prefix)).toBe(false);
    expect(client.getQueryState(p1List)?.isInvalidated).toBe(false);
  });

  it('оптимистично добавляет подзадачу в branch и detail на Enter (0 мс) и заменяет реальной после 201 (#1892)', async () => {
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
    client.setQueryData<TaskBranch>(branchKey, {
      root: {
        id: 'root-1',
        number: 10,
        title: 'Родитель',
        hidden: false,
        stageName: 'В работе',
        stageColor: 'neutral',
        systemState: 'active',
        children: [],
      },
    });
    client.setQueryData<TaskDetail>(detailKey, {
      id: 'root-1',
      number: 10,
      title: 'Родитель',
      type: { id: 't-type', code: 'task', name: 'Задача' },
      stage: { id: 'st-1', name: 'В работе', color: 'blue', systemState: 'active', order: 1 },
      creator: { id: 'u-1', displayName: 'Автор', avatarUrl: null },
      subtasks: [],
    } as unknown as TaskDetail);

    const { result } = renderHook(() => useCreateTask(), { wrapper: wrapper(client) });
    act(() => result.current.mutate({ title: 'Мгновенная', parentId: 'root-1' }));

    // Ещё до ответа сервера temp-узел уже в дереве и в списке подзадач карточки.
    await waitFor(() => {
      const branch = client.getQueryData<TaskBranch>(branchKey);
      expect(branch?.root.children).toHaveLength(1);
      expect(isTempTaskId(branch!.root.children[0]!.id)).toBe(true);
    });
    const detailBefore = client.getQueryData<TaskDetail>(detailKey)!;
    expect(detailBefore.subtasks).toHaveLength(1);
    expect(isTempTaskId(detailBefore.subtasks[0]!.id)).toBe(true);

    // Ответ 201 заменяет temp на реальный id/number и ставит метку invalidateNow на branchAll.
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

  it('при ошибке 422 точечно откатывает только упавшую подзадачу, не трогая параллельно созданную (#1892)', async () => {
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
    client.setQueryData<TaskBranch>(branchKey, {
      root: {
        id: 'root-1',
        number: 10,
        title: 'Родитель',
        hidden: false,
        stageName: 'В работе',
        stageColor: 'neutral',
        systemState: 'active',
        children: [],
      },
    });

    const { result: m1 } = renderHook(() => useCreateTask(), { wrapper: wrapper(client) });
    const { result: m2 } = renderHook(() => useCreateTask(), { wrapper: wrapper(client) });

    act(() => {
      m1.current.mutate({ title: 'Первая-упадёт', parentId: 'root-1' });
      m2.current.mutate({ title: 'Вторая-успех', parentId: 'root-1' });
    });

    await waitFor(() => {
      expect(client.getQueryData<TaskBranch>(branchKey)?.root.children).toHaveLength(2);
    });

    // Первая падает с 422, вторая успевает 201 — в дереве остаётся только вторая.
    await act(async () => {
      pending[0]!(
        new Response(
          JSON.stringify({ code: 'PROCESS_TYPE_FIELDS_REQUIRED', message: 'Обязательные поля' }),
          {
            status: 422,
            headers: { 'content-type': 'application/json' },
          },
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
    const finalChildren = client.getQueryData<TaskBranch>(branchKey)!.root.children;
    expect(finalChildren.map((c) => c.id)).toEqual(['real-2']);
  });
});
