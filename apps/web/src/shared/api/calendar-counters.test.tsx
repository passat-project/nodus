// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const apiMock = vi.fn();
vi.mock('../api-client.js', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}));

vi.mock('./api-mock-config.js', () => ({
  isDomainMocked: () => false,
}));

const authState = {
  user: null as { id: string; modules?: string[] } | null,
};
vi.mock('../auth-store.js', () => ({
  useAuthStore: (sel: (s: typeof authState) => unknown) => sel(authState),
}));

import { useCalendarCounters } from './calendar-counters.js';

function createWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
}

afterEach(() => {
  apiMock.mockReset();
  authState.user = null;
});

describe('useCalendarCounters (#1495)', () => {
  it('не шлёт запрос при выключенном фичефлаге calendar (I10)', () => {
    authState.user = { id: 'u-1', modules: ['tasks'] };
    const { result } = renderHook(() => useCalendarCounters(), { wrapper: createWrapper() });
    expect(result.current.fetchStatus).toBe('idle');
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('запрашивает GET /calendar/counters при включённом модуле calendar', async () => {
    authState.user = { id: 'u-1', modules: ['calendar'] };
    const payload = {
      buckets: { urgent: 0, important: 1, normal: 2, quiet: 0 },
      invitations: { urgent: 0, important: 1, normal: 0, quiet: 0 },
      requests: { urgent: 0, important: 0, normal: 2, quiet: 0 },
      canReviewRequests: true,
    };
    apiMock.mockResolvedValueOnce(payload);

    const { result } = renderHook(() => useCalendarCounters(), { wrapper: createWrapper() });
    await waitFor(() => expect(result.current.data).toEqual(payload));
    expect(apiMock).toHaveBeenCalledWith('/calendar/counters');
  });
});
