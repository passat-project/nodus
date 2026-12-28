// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, type InfiniteData } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Paginated, TaskDetail, TaskListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { toast } from 'sonner';

import { tasksKeys } from '../../../shared/api/tasks-keys.js';
import {
  useAddTaskParticipant,
  useRemoveTaskParticipant,
  useSetTaskAssignee,
} from './participants-api.js';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const server = setupServer();

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.clearAllMocks();
});
afterAll(() => server.close());

function makeClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function wrapperFor(client: QueryClient) {
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

const secretError = {
  code: 'PROJECT_TASK_MEMBERS_INVALID',
  message: 'fail',
  details: { projectId: 'p-1', userIds: ['u-1'] },
};

describe('ошибка состава секретного проекта в карточке (#674)', () => {
  it('добавление соисполнителя: имя в тосте, userName не уходит в API', async () => {
    let body: unknown;
    server.use(
      http.post('/api/v1/tasks/t-1/participants', async ({ request }) => {
        body = await request.json();
        return HttpResponse.json(secretError, { status: 422 });
      }),
    );
    const { result } = renderHook(() => useAddTaskParticipant('t-1'), {
      wrapper: wrapperFor(makeClient()),
    });

    act(() => {
      result.current.mutate({ userId: 'u-1', role: 'coexecutor', userName: 'Иванов И.' });
    });

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(`${ui.projects.secretMembersNoAccess}: Иванов И.`),
    );
    expect(body).toEqual({ userId: 'u-1', role: 'coexecutor' });
  });

  it('смена ответственного: имя в тосте, userName не уходит в API', async () => {
    let body: unknown;
    server.use(
      http.patch('/api/v1/tasks/t-1', async ({ request }) => {
        body = await request.json();
        return HttpResponse.json(secretError, { status: 422 });
      }),
    );
    const { result } = renderHook(() => useSetTaskAssignee('t-1'), {
      wrapper: wrapperFor(makeClient()),
    });

    act(() => {
      result.current.mutate({ assigneeId: 'u-1', userName: 'Иванов И.' });
    });

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(`${ui.projects.secretMembersNoAccess}: Иванов И.`),
    );
    expect(body).toEqual({ assigneeId: 'u-1' });
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('оптимистичность участников и ответственного с откатом при ошибке (I4, #1968)', () => {
  const baseRow = {
    id: 't-opt',
    title: 'Задача',
    assignee: { id: 'u-old', displayName: 'Старый Исполнитель', avatarUrl: null },
    participants: [{ id: 'u-p1', displayName: 'Участник Первый', avatarUrl: null }],
    observers: [],
  } as unknown as TaskListItem;
  const baseDetail = { ...baseRow, description: '' } as unknown as TaskDetail;
  const pagesOf = (item: TaskListItem): InfiniteData<Paginated<TaskListItem>> => ({
    pages: [{ items: [item], nextCursor: null }],
    pageParams: [null],
  });

  it('useAddTaskParticipant оптимистично добавляет участника, откатывает при 500 и инвалидирует detail/listPages', async () => {
    const client = makeClient();
    const invalidateSpy = vi.spyOn(client, 'invalidateQueries');
    client.setQueryData(tasksKeys.detail('t-opt'), baseDetail);
    client.setQueryData(tasksKeys.listPages(), pagesOf(baseRow));
    const gate = deferred<Response>();
    server.use(http.post('/api/v1/tasks/t-opt/participants', () => gate.promise));

    const { result } = renderHook(() => useAddTaskParticipant('t-opt'), {
      wrapper: wrapperFor(client),
    });

    await act(async () => {
      result.current.mutate({
        userId: 'u-new',
        role: 'observer',
        user: { id: 'u-new', displayName: 'Новый Наблюдатель', avatarUrl: null },
      });
    });

    // До ответа сервера наблюдатель уже отображается в карточке и списке.
    expect(client.getQueryData<TaskDetail>(tasksKeys.detail('t-opt'))?.observers).toEqual([
      { id: 'u-new', displayName: 'Новый Наблюдатель', avatarUrl: null },
    ]);

    await act(async () => {
      gate.resolve(HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'fail' }, { status: 500 }));
    });
    await waitFor(() => {
      expect(client.getQueryData<TaskDetail>(tasksKeys.detail('t-opt'))?.observers).toEqual([]);
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: tasksKeys.detail('t-opt') });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: tasksKeys.listPages() });
  });

  it('useRemoveTaskParticipant оптимистично убирает участника, откатывает при 500 и инвалидирует detail/listPages', async () => {
    const client = makeClient();
    const invalidateSpy = vi.spyOn(client, 'invalidateQueries');
    client.setQueryData(tasksKeys.detail('t-opt'), baseDetail);
    client.setQueryData(tasksKeys.listPages(), pagesOf(baseRow));
    const gate = deferred<Response>();
    server.use(http.delete('/api/v1/tasks/t-opt/participants/u-p1', () => gate.promise));

    const { result } = renderHook(() => useRemoveTaskParticipant('t-opt'), {
      wrapper: wrapperFor(client),
    });

    await act(async () => {
      result.current.mutate({ userId: 'u-p1' });
    });
    expect(client.getQueryData<TaskDetail>(tasksKeys.detail('t-opt'))?.participants).toEqual([]);

    await act(async () => {
      gate.resolve(HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'fail' }, { status: 500 }));
    });
    await waitFor(() => {
      expect(client.getQueryData<TaskDetail>(tasksKeys.detail('t-opt'))?.participants).toHaveLength(
        1,
      );
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: tasksKeys.detail('t-opt') });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: tasksKeys.listPages() });
  });

  it('useSetTaskAssignee оптимистично меняет ответственного, откатывает при 500 и инвалидирует detail/listPages', async () => {
    const client = makeClient();
    const invalidateSpy = vi.spyOn(client, 'invalidateQueries');
    client.setQueryData(tasksKeys.detail('t-opt'), baseDetail);
    client.setQueryData(tasksKeys.listPages(), pagesOf(baseRow));
    const gate = deferred<Response>();
    server.use(http.patch('/api/v1/tasks/t-opt', () => gate.promise));

    const { result } = renderHook(() => useSetTaskAssignee('t-opt'), {
      wrapper: wrapperFor(client),
    });

    await act(async () => {
      result.current.mutate({
        assigneeId: 'u-p1',
        user: { id: 'u-p1', displayName: 'Участник Первый', avatarUrl: null },
      });
    });

    const opt = client.getQueryData<TaskDetail>(tasksKeys.detail('t-opt'));
    expect(opt?.assignee?.id).toBe('u-p1');
    expect(opt?.participants).toEqual([]);

    await act(async () => {
      gate.resolve(HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'fail' }, { status: 500 }));
    });
    await waitFor(() => {
      expect(client.getQueryData<TaskDetail>(tasksKeys.detail('t-opt'))?.assignee?.id).toBe(
        'u-old',
      );
      expect(client.getQueryData<TaskDetail>(tasksKeys.detail('t-opt'))?.participants).toHaveLength(
        1,
      );
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: tasksKeys.detail('t-opt') });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: tasksKeys.listPages() });
  });
});
