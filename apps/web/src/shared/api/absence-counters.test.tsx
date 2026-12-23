// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_UNREAD_BUCKETS, type AbsenceCounters } from '@nodus/contracts';

import { ApiError } from '../api-client.js';
import { useAuthStore } from '../auth-store.js';
import { shouldRetryQuery } from '../lib/query-client.js';
import { useAbsenceCounters } from './absence-counters.js';

const apiMock = vi.hoisted(() => vi.fn());
vi.mock('../api-client.js', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, api: (...args: unknown[]) => apiMock(...args) };
});
vi.mock('./api-mock-config.js', () => ({ isDomainMocked: () => false }));

/** Создаёт обёртку `QueryClientProvider` с политикой ретраев приложения (`shouldRetryQuery`). */
function createWrapper() {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: shouldRetryQuery,
        retryDelay: 0,
      },
    },
  });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

const sampleCounters: AbsenceCounters = {
  buckets: { ...EMPTY_UNREAD_BUCKETS, important: 2 },
  inbox: { ...EMPTY_UNREAD_BUCKETS, important: 2 },
  mine: { ...EMPTY_UNREAD_BUCKETS },
  canApprove: true,
};

describe('useAbsenceCounters (W9-21)', () => {
  beforeEach(() => {
    apiMock.mockReset();
    useAuthStore.setState({
      user: {
        id: 'u-1',
        email: 'u@nodus.local',
        displayName: 'Пользователь',
        modules: ['absences'],
      } as never,
    });
  });

  afterEach(() => {
    cleanup();
    useAuthStore.setState({ user: null });
  });

  it('наследует shouldRetryQuery и повторяет запрос после временной ошибки 5xx', async () => {
    apiMock
      .mockRejectedValueOnce(new ApiError('INTERNAL', 'server error', 500))
      .mockResolvedValueOnce(sampleCounters);

    const { result } = renderHook(() => useAbsenceCounters(), { wrapper: createWrapper() });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(apiMock).toHaveBeenCalledTimes(2);
    expect(result.current.data).toEqual(sampleCounters);
  });

  it('не повторяет запрос при клиентской ошибке 4xx', async () => {
    apiMock.mockRejectedValue(new ApiError('FORBIDDEN', 'forbidden', 403));

    const { result } = renderHook(() => useAbsenceCounters(), { wrapper: createWrapper() });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(apiMock).toHaveBeenCalledTimes(1);
  });

  it('не делает запрос при выключенном модуле absences (I10)', () => {
    useAuthStore.setState({
      user: {
        id: 'u-1',
        email: 'u@nodus.local',
        displayName: 'Пользователь',
        modules: ['chat'],
      } as never,
    });

    const { result } = renderHook(() => useAbsenceCounters(), { wrapper: createWrapper() });
    expect(result.current.fetchStatus).toBe('idle');
    expect(apiMock).not.toHaveBeenCalled();
  });
});
