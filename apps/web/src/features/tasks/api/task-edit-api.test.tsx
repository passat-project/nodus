// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import {
  QueryClient,
  QueryClientProvider,
  type InfiniteData,
  type QueryClientProviderProps,
} from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ErrorCode,
  errorMessages,
  type Paginated,
  type TaskDetail,
  type TaskListItem,
} from '@nodus/contracts';
import { toast } from 'sonner';

import { tasksKeys } from '../../../shared/api/tasks-keys.js';
import { useUpdateTask } from './task-edit-api.js';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const TASK_ID = '30000000-0000-4000-8000-000000000007';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeWrapper(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(
      QueryClientProvider,
      { client } satisfies QueryClientProviderProps,
      children,
    );
  };
}

/** Контролируемый deferred: ответ сервера отпускаем вручную (детерминизм, без миллисекунд). */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const row = { id: TASK_ID, title: 'Старое', priority: 'normal' } as TaskListItem;
const pagesOf = (item: TaskListItem): InfiniteData<Paginated<TaskListItem>> => ({
  pages: [{ items: [item], nextCursor: null }],
  pageParams: [null],
});
const titleIn = (client: QueryClient, key: readonly unknown[]) =>
  client.getQueryData<InfiniteData<Paginated<TaskListItem>>>(key)?.pages[0]?.items[0]?.title;

describe('useUpdateTask: канон оптимистичной правки полей (I4)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('cancel → патч детали и ВСЕХ журналов до ответа; ошибка → откат всех', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const mineKey = tasksKeys.listPages();
    const allKey = tasksKeys.listPages({ scope: 'all' });
    client.setQueryData<TaskDetail>(tasksKeys.detail(TASK_ID), {
      ...row,
      description: '',
    } as TaskDetail);
    client.setQueryData(mineKey, pagesOf(row));
    client.setQueryData(allKey, pagesOf(row));
    const cancel = vi.spyOn(client, 'cancelQueries');
    const gate = deferred<Response>();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) =>
        init?.method === 'PATCH' ? gate.promise : jsonResponse(200, {}),
      ),
    );

    const { result } = renderHook(() => useUpdateTask(TASK_ID), { wrapper: makeWrapper(client) });
    await act(async () => {
      result.current.mutate({ title: 'Новое' });
    });

    // Летящие рефечи журнала и детали отменены — они затёрли бы патч.
    expect(cancel).toHaveBeenCalledWith({ queryKey: tasksKeys.detail(TASK_ID) });
    expect(cancel).toHaveBeenCalledWith({ queryKey: mineKey });
    // До ответа сервера: деталь и оба журнала уже с новым значением.
    expect(client.getQueryData<TaskDetail>(tasksKeys.detail(TASK_ID))?.title).toBe('Новое');
    expect(titleIn(client, mineKey)).toBe('Новое');
    expect(titleIn(client, allKey)).toBe('Новое');

    await act(async () => {
      gate.resolve(jsonResponse(500, { code: 'INTERNAL_ERROR', message: 'x' }));
    });
    await waitFor(() => {
      expect(client.getQueryData<TaskDetail>(tasksKeys.detail(TASK_ID))?.title).toBe('Старое');
    });
    expect(titleIn(client, mineKey)).toBe('Старое');
    expect(titleIn(client, allKey)).toBe('Старое');
  });

  it('отвязка projectId: null очищает project/node оптимистично, а 422-ошибка показывает текст из errorMessages', async () => {
    vi.mocked(toast.error).mockClear();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData<TaskDetail>(tasksKeys.detail(TASK_ID), {
      ...row,
      description: '',
      project: { id: 'p-1', name: 'Договор', color: 'blue' },
      nodeId: 'n-1',
      nodeRef: { id: 'n-1', name: 'АР', kindName: 'Комплект', color: 'blue', icon: 'folder' },
    } as unknown as TaskDetail);

    const gate = deferred<Response>();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) =>
        init?.method === 'PATCH' ? gate.promise : jsonResponse(200, {}),
      ),
    );

    const { result } = renderHook(() => useUpdateTask(TASK_ID), { wrapper: makeWrapper(client) });
    await act(async () => {
      result.current.mutate({ projectId: null, lockReason: 'перенос' });
    });

    const optimistic = client.getQueryData<TaskDetail>(tasksKeys.detail(TASK_ID));
    expect(optimistic?.project).toBeNull();
    expect(optimistic?.nodeId).toBeNull();
    expect(optimistic?.nodeRef).toBeNull();

    await act(async () => {
      gate.resolve(
        jsonResponse(422, {
          code: ErrorCode.PROCESS_TYPE_NOT_ALLOWED_IN_PROJECT,
          message: 'Not allowed',
        }),
      );
    });

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        errorMessages[ErrorCode.PROCESS_TYPE_NOT_ALLOWED_IN_PROJECT],
      );
    });
    expect(client.getQueryData<TaskDetail>(tasksKeys.detail(TASK_ID))?.project?.id).toBe('p-1');
  });

  it('выбор нового проекта оптимистично обновляет карточку и журнал, не шлёт optimisticProject в API и откатывается при ошибке (#1968)', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const listKey = tasksKeys.listPages();
    const initialProject = {
      id: 'p-1',
      code: 'П-1',
      name: 'Старый проект',
      color: 'blue' as const,
    };
    const nextProject = { id: 'p-2', code: 'П-2', name: 'Новый проект', color: 'green' as const };
    client.setQueryData<TaskDetail>(tasksKeys.detail(TASK_ID), {
      ...row,
      description: '',
      project: initialProject,
      nodeId: 'n-1',
      nodeRef: { id: 'n-1', name: 'АР', kindName: 'Комплект', color: 'blue', icon: 'folder' },
    } as unknown as TaskDetail);
    client.setQueryData(listKey, pagesOf({ ...row, project: initialProject } as TaskListItem));

    let sentBody: unknown;
    const gate = deferred<Response>();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'PATCH') {
          sentBody = JSON.parse(String(init.body));
          return gate.promise;
        }
        return jsonResponse(200, {});
      }),
    );

    const { result } = renderHook(() => useUpdateTask(TASK_ID), { wrapper: makeWrapper(client) });
    await act(async () => {
      result.current.mutate({ projectId: 'p-2', optimisticProject: nextProject });
    });

    const optDetail = client.getQueryData<TaskDetail>(tasksKeys.detail(TASK_ID));
    expect(optDetail?.project?.id).toBe('p-2');
    expect(optDetail?.project?.name).toBe('Новый проект');
    expect(optDetail?.nodeId).toBeNull();
    expect(optDetail?.nodeRef).toBeNull();
    expect(
      client.getQueryData<InfiniteData<Paginated<TaskListItem>>>(listKey)?.pages[0]?.items[0]
        ?.project?.id,
    ).toBe('p-2');
    expect(sentBody).toEqual({ projectId: 'p-2' });

    await act(async () => {
      gate.resolve(jsonResponse(500, { code: 'INTERNAL_ERROR', message: 'fail' }));
    });
    await waitFor(() => {
      expect(client.getQueryData<TaskDetail>(tasksKeys.detail(TASK_ID))?.project?.id).toBe('p-1');
    });
    expect(
      client.getQueryData<InfiniteData<Paginated<TaskListItem>>>(listKey)?.pages[0]?.items[0]
        ?.project?.id,
    ).toBe('p-1');
  });
});
