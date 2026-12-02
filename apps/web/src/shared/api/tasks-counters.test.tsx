// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAuthStore } from '../auth-store.js';
import { useTaskCounters } from './tasks-counters.js';

const apiMock = vi.fn();

vi.mock('../api-client.js', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}));

vi.mock('./api-mock-config.js', () => ({
  isDomainMocked: () => false,
}));

/** Обёртка QueryClient для хука счётчика задач (#438). */
function createWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
}

describe('useTaskCounters (#438)', () => {
  beforeEach(() => {
    apiMock.mockReset();
    useAuthStore.setState({ user: null });
  });

  it('запрашивает GET /tasks/counters при активном модуле tasks и возвращает счётчик', async () => {
    apiMock.mockResolvedValue({ actionRequired: 4 });
    useAuthStore.setState({
      user: {
        id: 'u1',
        email: 'a@b.by',
        displayName: 'Иван',
        permissions: [],
        modules: ['tasks'],
      } as never,
    });

    const { result } = renderHook(() => useTaskCounters(), { wrapper: createWrapper() });
    await waitFor(() => expect(result.current.data).toEqual({ actionRequired: 4 }));
    expect(apiMock).toHaveBeenCalledWith('/tasks/counters');
  });

  it('не делает запрос при выключенном модуле tasks', () => {
    useAuthStore.setState({
      user: {
        id: 'u1',
        email: 'a@b.by',
        displayName: 'Иван',
        permissions: [],
        modules: ['chat'],
      } as never,
    });

    const { result } = renderHook(() => useTaskCounters(), { wrapper: createWrapper() });
    expect(result.current.fetchStatus).toBe('idle');
    expect(apiMock).not.toHaveBeenCalled();
  });
});
