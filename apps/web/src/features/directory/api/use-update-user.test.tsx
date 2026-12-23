// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import {
  QueryClient,
  QueryClientProvider,
  type QueryClientProviderProps,
} from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UserCard } from '@nodus/contracts';

import { rolesKeys } from '../../../shared/api/roles.js';
import {
  directoryKeys,
  useActivateUser,
  useDeactivateUser,
  useUpdateUser,
} from './directory-api.js';

/**
 * Оптимистичность правки сотрудника (#441, I4/patterns.md): патч карточки
 * применяется ДО ответа сервера (контролируемый deferred), ошибка — откат по
 * снапшоту. Без миллисекундных ожиданий.
 */

const USER_ID = '11111111-1111-4111-8111-111111111111';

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

const card = (overrides: Partial<UserCard> = {}): UserCard => ({
  id: USER_ID,
  email: 'user@test.local',
  displayName: 'Сотрудник Тест',
  status: 'active',
  lastName: 'Тест',
  firstName: 'Сотрудник',
  middleName: null,
  managerId: null,
  departmentId: 'dep-1',
  positionId: null,
  mobilePhone: null,
  city: null,
  officeLocation: null,
  isRemote: false,
  workRate: null,
  gender: null,
  birthDate: null,
  hiredAt: null,
  workdayStart: null,
  avatarUrl: null,
  roles: [],
  customFields: {},
  createdAt: '2026-09-24T09:00:00Z',
  updatedAt: '2026-09-24T09:00:00Z',
  ...overrides,
});

function stubPatch(gate: Promise<Response>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) =>
      (init?.method ?? 'GET') === 'PATCH'
        ? gate
        : new Response(JSON.stringify({ items: [], nextCursor: null }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
    ),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useUpdateUser — оптимистичность (#441)', () => {
  it('патч карточки в кэше ДО ответа сервера, onSuccess — серверная версия', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(directoryKeys.userCard(USER_ID), card());
    const gate = deferred<Response>();
    stubPatch(gate.promise);
    const { result } = renderHook(() => useUpdateUser(USER_ID), {
      wrapper: makeWrapper(client),
    });

    await act(async () => {
      result.current.mutate({ body: { departmentId: 'dep-2' } });
    });

    // Оптимистично: до resolve.
    expect((client.getQueryData(directoryKeys.userCard(USER_ID)) as UserCard).departmentId).toBe(
      'dep-2',
    );

    await act(async () => {
      gate.resolve(
        new Response(JSON.stringify(card({ departmentId: 'dep-2' })), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect((client.getQueryData(directoryKeys.userCard(USER_ID)) as UserCard).departmentId).toBe(
      'dep-2',
    );
  });

  it('ошибка сервера — откат кэша к исходной карточке', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(directoryKeys.userCard(USER_ID), card());
    const gate = deferred<Response>();
    stubPatch(gate.promise);
    const { result } = renderHook(() => useUpdateUser(USER_ID), {
      wrapper: makeWrapper(client),
    });

    await act(async () => {
      result.current.mutate({ body: { city: 'Витебск' } });
    });
    expect((client.getQueryData(directoryKeys.userCard(USER_ID)) as UserCard).city).toBe('Витебск');

    await act(async () => {
      gate.resolve(
        new Response(
          JSON.stringify({
            code: 'DIRECTORY_REFERENCE_INVALID',
            message: 'bad',
            traceId: 't',
          }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        ),
      );
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect((client.getQueryData(directoryKeys.userCard(USER_ID)) as UserCard).city).toBeNull();
  });
});

describe('useUpdateUser — кастомные атрибуты (#814)', () => {
  it('частичный патч мержится в кэш, null удаляет ключ, ссылки добавляются', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(
      directoryKeys.userCard(USER_ID),
      card({
        customFields: { 'cf-a': 'А', 'cf-b': 'Б' },
        customFieldRefs: [
          { kind: 'user', id: 'u-1', name: 'Иван', avatarUrl: null, archived: false },
        ],
      }),
    );
    const gate = deferred<Response>();
    stubPatch(gate.promise);
    const { result } = renderHook(() => useUpdateUser(USER_ID), {
      wrapper: makeWrapper(client),
    });

    await act(async () => {
      result.current.mutate({
        body: { customFields: { 'cf-a': 'А2', 'cf-b': null } },
        customFieldRefs: [
          { kind: 'user', id: 'u-2', name: 'Пётр', avatarUrl: null, archived: false },
        ],
      });
    });

    const optimistic = client.getQueryData(directoryKeys.userCard(USER_ID)) as UserCard;
    expect(optimistic.customFields).toEqual({ 'cf-a': 'А2' });
    expect(optimistic.customFieldRefs?.map((ref) => ref.id)).toEqual(['u-1', 'u-2']);

    await act(async () => {
      gate.resolve(new Response('boom', { status: 500 }));
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    const rolledBack = client.getQueryData(directoryKeys.userCard(USER_ID)) as UserCard;
    expect(rolledBack.customFields).toEqual({ 'cf-a': 'А', 'cf-b': 'Б' });
  });
});

describe('инвалидация кэша ролей при мутациях сотрудника (W9-14)', () => {
  it('useUpdateUser, useDeactivateUser и useActivateUser инвалидируют rolesKeys.all в onSettled', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify(card()), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      ),
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const spy = vi.spyOn(client, 'invalidateQueries');

    const updateHook = renderHook(() => useUpdateUser(USER_ID), { wrapper: makeWrapper(client) });
    await act(async () => {
      await updateHook.result.current.mutateAsync({ body: { city: 'Минск' } });
    });
    expect(spy).toHaveBeenCalledWith({ queryKey: rolesKeys.all });

    spy.mockClear();
    const deactivateHook = renderHook(() => useDeactivateUser(USER_ID), {
      wrapper: makeWrapper(client),
    });
    await act(async () => {
      await deactivateHook.result.current.mutateAsync();
    });
    expect(spy).toHaveBeenCalledWith({ queryKey: rolesKeys.all });

    spy.mockClear();
    const activateHook = renderHook(() => useActivateUser(USER_ID), {
      wrapper: makeWrapper(client),
    });
    await act(async () => {
      await activateHook.result.current.mutateAsync();
    });
    expect(spy).toHaveBeenCalledWith({ queryKey: rolesKeys.all });
  });
});
