// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import {
  QueryClient,
  QueryClientProvider,
  type QueryClientProviderProps,
} from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode, errorMessages } from '@nodus/contracts';
import type { UserCard } from '@nodus/contracts';
import { toast } from 'sonner';

import { ApiError } from '../../../shared/api-client.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { chatKeys } from '../../../shared/chat/chat-keys.js';
import { uploadAvatar } from '../../../shared/chat/avatar-upload.js';
import { useRemoveMyAvatar, useSetMyAvatar } from './directory-api.js';

/**
 * #726: смена/удаление ЛИЧНОГО фото обязана сбрасывать кэш чата — в DTO
 * сообщения лежит копия `author.avatarUrl`, иначе старые пузыри живут со старым
 * фото до F5. Тест падает, если вызов `invalidateChatAvatarCaches` убрать из
 * мутаций (`directory-api.ts`).
 */

const card = (overrides: Partial<UserCard> = {}): UserCard => ({
  id: '11111111-1111-4111-8111-111111111111',
  email: 'user@test.local',
  displayName: 'Сотрудник Тест',
  status: 'active',
  lastName: 'Тест',
  firstName: 'Сотрудник',
  middleName: null,
  managerId: null,
  departmentId: null,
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
  avatarUrl: 'https://files.nodus.local/avatar/me.png',
  roles: [],
  customFields: {},
  createdAt: '2026-09-24T09:00:00Z',
  updatedAt: '2026-09-24T09:00:00Z',
  ...overrides,
});

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

/** Загрузка — XHR (apiUpload), для теста кэша подменяем сам uploadAvatar. */
vi.mock('../../../shared/chat/avatar-upload.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../shared/chat/avatar-upload.js')>();
  return { ...actual, uploadAvatar: vi.fn(async () => card()) };
});

function makeClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function wrapperFor(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(
      QueryClientProvider,
      { client } satisfies QueryClientProviderProps,
      children,
    );
  };
}

const avatarCalls = (spy: { mock: { calls: unknown[][] } }) =>
  spy.mock.calls
    .map(([filters]) => (filters as { queryKey?: readonly unknown[] } | undefined)?.queryKey)
    .filter((key) => key !== undefined);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  useAuthStore.setState({ user: null });
});

describe('Мутации своего аватара сбрасывают кэш чата (#726)', () => {
  it('useSetMyAvatar: после успеха инвалидирован весь кэш чата и обновлён avatarUrl в auth-store (#1299)', async () => {
    useAuthStore.setState({
      status: 'authenticated',
      user: {
        id: '11111111-1111-4111-8111-111111111111',
        email: 'user@test.local',
        displayName: 'Сотрудник Тест',
        permissions: [],
        avatarUrl: null,
      },
    });
    const client = makeClient();
    const spy = vi.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useSetMyAvatar(), { wrapper: wrapperFor(client) });

    const file = new File([new Uint8Array([1, 2, 3])], 'avatar.png', { type: 'image/png' });
    await act(async () => {
      result.current.mutate(file);
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(avatarCalls(spy)).toContainEqual(chatKeys.all);
    expect(useAuthStore.getState().user?.avatarUrl).toBe('https://files.nodus.local/avatar/me.png');
  });

  it('useRemoveMyAvatar: после успеха инвалидирован весь кэш чата и сброшен avatarUrl в auth-store (#1299)', async () => {
    useAuthStore.setState({
      status: 'authenticated',
      user: {
        id: '11111111-1111-4111-8111-111111111111',
        email: 'user@test.local',
        displayName: 'Сотрудник Тест',
        permissions: [],
        avatarUrl: 'https://files.nodus.local/avatar/me.png',
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify(card({ avatarUrl: null })), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      ),
    );
    const client = makeClient();
    const spy = vi.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useRemoveMyAvatar(), { wrapper: wrapperFor(client) });

    await act(async () => {
      result.current.mutate();
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(avatarCalls(spy)).toContainEqual(chatKeys.all);
    expect(useAuthStore.getState().user?.avatarUrl).toBeNull();
  });

  it('useSetMyAvatar: отказ сервера виден пользователю — тост по коду ошибки (#725)', async () => {
    vi.mocked(uploadAvatar).mockRejectedValueOnce(
      new ApiError(ErrorCode.FILE_AVATAR_TOO_LARGE_RESOLUTION, 'too big', 400),
    );
    const client = makeClient();
    const { result } = renderHook(() => useSetMyAvatar(), { wrapper: wrapperFor(client) });

    await act(async () => {
      result.current.mutate(new File([new Uint8Array([1])], 'photo.png', { type: 'image/png' }));
    });
    await waitFor(() => expect(result.current.isError).toBe(true));

    // Пиксельный лимит — свой текст, а не общее «фото не подошло».
    expect(toast.error).toHaveBeenCalledWith(
      errorMessages[ErrorCode.FILE_AVATAR_TOO_LARGE_RESOLUTION],
    );
  });

  it('useRemoveMyAvatar: отказ сервера тоже показывается тостом (не тишина)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              code: ErrorCode.INTERNAL_ERROR,
              message: 'boom',
              traceId: 't-1',
            }),
            { status: 500, headers: { 'content-type': 'application/json' } },
          ),
      ),
    );
    const client = makeClient();
    const { result } = renderHook(() => useRemoveMyAvatar(), { wrapper: wrapperFor(client) });

    await act(async () => {
      result.current.mutate();
    });
    await waitFor(() => expect(result.current.isError).toBe(true));

    expect(toast.error).toHaveBeenCalledWith(errorMessages[ErrorCode.INTERNAL_ERROR]);
  });
});
