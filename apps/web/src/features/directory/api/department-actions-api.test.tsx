// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import {
  QueryClient,
  QueryClientProvider,
  type QueryClientProviderProps,
} from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DepartmentNode, Paginated, UserListItem } from '@nodus/contracts';

import { rolesKeys } from '../../../shared/api/roles.js';
import { usersListKey } from '../../../shared/api/users-list.js';
import {
  useDeleteDepartment,
  useReorderDepartments,
  useTransferEmployee,
} from './department-actions-api.js';
import { directoryKeys } from './directory-keys.js';

/** #881: оптимистичные мутации действий с подразделением (I4). */

function makeWrapper(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(
      QueryClientProvider,
      { client } satisfies QueryClientProviderProps,
      children,
    );
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const node = (
  id: string,
  parentId: string | null,
  children: DepartmentNode[] = [],
): DepartmentNode => ({
  id,
  name: id,
  kind: 'management',
  parentId,
  headId: null,
  deputyIds: [],
  sortOrder: 0,
  isActive: true,
  headName: null,
  deputies: [],
  memberCount: 0,
  children,
});

const person = (id: string, departmentId: string | null): UserListItem => ({
  id,
  displayName: id,
  status: 'active',
  avatarUrl: null,
  positionName: null,
  departmentName: null,
  email: `${id}@test.local`,
  managerId: null,
  departmentId,
  positionId: null,
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useDeleteDepartment (#881)', () => {
  it('убирает ветку из кэша дерева до ответа; ошибка возвращает снапшот', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const key = directoryKeys.departments('management');
    client.setQueryData(key, [node('root', null, [node('child', 'root')])]);
    const gate = deferred<Response>();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => gate.promise),
    );
    const { result } = renderHook(() => useDeleteDepartment('management'), {
      wrapper: makeWrapper(client),
    });

    await act(async () => {
      result.current.mutate('child');
    });
    const optimistic = client.getQueryData<DepartmentNode[]>(key);
    expect(optimistic?.[0]?.children).toEqual([]);

    await act(async () => {
      gate.resolve(
        new Response(JSON.stringify({ code: 'CONFLICT', message: 'bad', traceId: 't' }), {
          status: 409,
          headers: { 'content-type': 'application/json' },
        }),
      );
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(client.getQueryData<DepartmentNode[]>(key)).toEqual([
      node('root', null, [node('child', 'root')]),
    ]);
  });

  it('инвалидирует кэш ролей после удаления подразделения (W9-14)', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const spy = vi.spyOn(client, 'invalidateQueries');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 204 })),
    );
    const { result } = renderHook(() => useDeleteDepartment('management'), {
      wrapper: makeWrapper(client),
    });

    await act(async () => {
      await result.current.mutateAsync('child');
    });
    expect(spy).toHaveBeenCalledWith({ queryKey: rolesKeys.all });
  });
});

describe('useTransferEmployee (#881)', () => {
  it('оптимистично меняет departmentId в справочнике; ошибка откатывает', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const previous: Paginated<UserListItem> = {
      items: [person('u1', 'old'), person('u2', 'old')],
      nextCursor: null,
    };
    client.setQueryData(usersListKey, previous);
    const gate = deferred<Response>();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => gate.promise),
    );
    const { result } = renderHook(() => useTransferEmployee(), {
      wrapper: makeWrapper(client),
    });

    await act(async () => {
      result.current.mutate({ userId: 'u1', departmentId: 'new' });
    });
    expect(client.getQueryData<Paginated<UserListItem>>(usersListKey)?.items[0]?.departmentId).toBe(
      'new',
    );

    await act(async () => {
      gate.resolve(
        new Response(JSON.stringify({ code: 'CONFLICT', message: 'bad', traceId: 't' }), {
          status: 409,
          headers: { 'content-type': 'application/json' },
        }),
      );
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(client.getQueryData(usersListKey)).toEqual(previous);
  });

  it('убирание из подразделения: departmentId=null оптимистично очищает ссылку (#883)', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const previous: Paginated<UserListItem> = {
      items: [person('u1', 'old')],
      nextCursor: null,
    };
    client.setQueryData(usersListKey, previous);
    const gate = deferred<Response>();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => gate.promise),
    );
    const { result } = renderHook(
      () => useTransferEmployee({ successMessage: 'Сотрудник убран из подразделения' }),
      { wrapper: makeWrapper(client) },
    );

    await act(async () => {
      result.current.mutate({ userId: 'u1', departmentId: null });
    });
    expect(client.getQueryData<Paginated<UserListItem>>(usersListKey)?.items[0]?.departmentId).toBe(
      null,
    );

    await act(async () => {
      gate.resolve(
        new Response(JSON.stringify({}), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
  });

  it('инвалидирует кэш ролей после перевода сотрудника (W9-14)', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const spy = vi.spyOn(client, 'invalidateQueries');
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({}), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      ),
    );
    const { result } = renderHook(() => useTransferEmployee(), {
      wrapper: makeWrapper(client),
    });

    await act(async () => {
      await result.current.mutateAsync({ userId: 'u1', departmentId: 'new' });
    });
    expect(spy).toHaveBeenCalledWith({ queryKey: rolesKeys.all });
  });
});

describe('useReorderDepartments (#1483)', () => {
  it('оптимистично переставляет детей и колонки до ответа сервера; ошибка откатывает (I4)', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const key = directoryKeys.departments('management');
    const initial = [node('root', null, [node('a', 'root'), node('b', 'root')])];
    client.setQueryData(key, initial);
    const gate = deferred<Response>();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => gate.promise),
    );
    const { result } = renderHook(() => useReorderDepartments('management'), {
      wrapper: makeWrapper(client),
    });

    await act(async () => {
      result.current.mutate({
        parentId: 'root',
        items: [
          { id: 'b', sortOrder: 0, layoutColumn: 0 },
          { id: 'a', sortOrder: 1, layoutColumn: 1 },
        ],
      });
    });

    const optimistic = client.getQueryData<DepartmentNode[]>(key);
    expect(optimistic?.[0]?.children.map((c) => [c.id, c.layoutColumn])).toEqual([
      ['b', 0],
      ['a', 1],
    ]);

    await act(async () => {
      gate.resolve(
        new Response(JSON.stringify({ code: 'FORBIDDEN', message: 'no', traceId: 't' }), {
          status: 403,
          headers: { 'content-type': 'application/json' },
        }),
      );
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(client.getQueryData<DepartmentNode[]>(key)).toEqual(initial);
  });

  it('сериализует быструю серию перетаскиваний через scope и не перетирает свежий кэш первой мутацией', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const key = directoryKeys.departments('management');
    client.setQueryData(key, [
      node('root', null, [node('a', 'root'), node('b', 'root'), node('c', 'root')]),
    ]);
    const invalidateSpy = vi.spyOn(client, 'invalidateQueries');
    const gates = [deferred<Response>(), deferred<Response>()];
    let fetchCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        const idx = fetchCalls;
        fetchCalls += 1;
        return gates[idx]!.promise;
      }),
    );
    const { result } = renderHook(() => useReorderDepartments('management'), {
      wrapper: makeWrapper(client),
    });

    await act(async () => {
      result.current.mutate({
        parentId: 'root',
        items: [
          { id: 'b', sortOrder: 0, layoutColumn: 0 },
          { id: 'a', sortOrder: 1, layoutColumn: 0 },
          { id: 'c', sortOrder: 2, layoutColumn: 1 },
        ],
      });
      result.current.mutate({
        parentId: 'root',
        items: [
          { id: 'c', sortOrder: 0, layoutColumn: 0 },
          { id: 'b', sortOrder: 1, layoutColumn: 0 },
          { id: 'a', sortOrder: 2, layoutColumn: 1 },
        ],
      });
    });

    // Сетевой запрос второй мутации ждёт первую (scope), а кэш уже показывает вторую (I4).
    expect(fetchCalls).toBe(1);
    expect(client.getQueryData<DepartmentNode[]>(key)?.[0]?.children.map((c) => c.id)).toEqual([
      'c',
      'b',
      'a',
    ]);

    // Завершается первая мутация — invalidateQueries ещё не запускается, стартует вторая.
    await act(async () => {
      gates[0]!.resolve(new Response(null, { status: 204 }));
    });
    await waitFor(() => expect(fetchCalls).toBe(2));
    expect(invalidateSpy).not.toHaveBeenCalled();

    // Завершается вторая — теперь запускается ровно одна инвалидация.
    await act(async () => {
      gates[1]!.resolve(new Response(null, { status: 204 }));
    });
    await waitFor(() => expect(invalidateSpy).toHaveBeenCalledTimes(1));
  });
});
