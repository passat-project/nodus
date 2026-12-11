// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAuthStore } from '../auth-store.js';
import { useProjectCounters } from './projects-counters.js';

const apiMock = vi.fn();

vi.mock('../api-client.js', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}));

vi.mock('./api-mock-config.js', () => ({
  isDomainMocked: () => false,
}));

function createWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
}

describe('useProjectCounters (#1416)', () => {
  beforeEach(() => {
    apiMock.mockReset();
    useAuthStore.setState({ user: null });
  });

  it('запрашивает GET /projects/counters при активном модуле projects', async () => {
    const payload = {
      actionRequired: 2,
      buckets: { urgent: 0, important: 1, normal: 1, quiet: 0 },
    };
    apiMock.mockResolvedValue(payload);
    useAuthStore.setState({
      user: {
        id: 'u1',
        email: 'a@b.by',
        displayName: 'Иван',
        permissions: [],
        modules: ['projects'],
      } as never,
    });

    const { result } = renderHook(() => useProjectCounters(), { wrapper: createWrapper() });
    await waitFor(() => expect(result.current.data).toEqual(payload));
    expect(apiMock).toHaveBeenCalledWith('/projects/counters');
  });

  it('не делает запрос при выключенном модуле projects', () => {
    useAuthStore.setState({
      user: {
        id: 'u1',
        email: 'a@b.by',
        displayName: 'Иван',
        permissions: [],
        modules: ['tasks'],
      } as never,
    });

    const { result } = renderHook(() => useProjectCounters(), { wrapper: createWrapper() });
    expect(result.current.fetchStatus).toBe('idle');
    expect(apiMock).not.toHaveBeenCalled();
  });
});
