// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode, errorMessages } from '@nodus/contracts';
import { toast } from 'sonner';

import { ApiError } from '../api-client.js';

const apiMock = vi.fn();

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('../api-client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api-client.js')>();
  return { ...actual, api: (...args: unknown[]) => apiMock(...args) };
});

import { useUpdateConversation } from './conversation-actions.js';

function wrapper(client: QueryClient) {
  return ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
}

beforeEach(() => {
  apiMock.mockReset();
  vi.mocked(toast.error).mockClear();
});

describe('useUpdateConversation — ошибки PATCH (#1960)', () => {
  it('409 CHAT_SNOOZE_UNREAD показывает понятный тост и инвалидирует строки/списки', async () => {
    apiMock.mockRejectedValueOnce(
      new ApiError(ErrorCode.CHAT_SNOOZE_UNREAD, 'Unread messages', 409),
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useUpdateConversation(), { wrapper: wrapper(client) });

    result.current.mutate({ id: 'conv-1', body: { snoozed: true } });

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(errorMessages[ErrorCode.CHAT_SNOOZE_UNREAD]),
    );
    expect(invalidate).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: ['chat', 'conversations'] }),
    );
  });
});
