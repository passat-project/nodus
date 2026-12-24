// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@nodus/contracts';

vi.mock('../api-client.js', () => ({
  api: vi.fn(),
}));

import { api } from '../api-client.js';
import { useBatchedMessagesLookup, useMessagesLookup } from './message-lookup-api.js';

const MSG_1 = {
  id: '11111111-1111-4111-8111-111111111111',
  conversationId: 'conv-1',
  text: 'Итог в чате',
  attachments: [],
} as unknown as ChatMessage;

afterEach(() => {
  vi.clearAllMocks();
});

describe('useMessagesLookup + useBatchedMessagesLookup (#1848)', () => {
  it('делят единый формат кэша MessageLookupResult на одном QueryClient без конфликта типов', async () => {
    vi.mocked(api).mockResolvedValue({ items: [MSG_1] });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: qc }, children);

    // 1. Сначала отрабатывает useMessagesLookup (карточка задачи).
    const single = renderHook(() => useMessagesLookup('conv-1', [MSG_1.id], true), { wrapper });
    await waitFor(() => expect(single.result.current.data?.items).toHaveLength(1));

    // 2. Затем открывается панель «Все результаты» и читает тот же ключ через useBatchedMessagesLookup.
    const batched = renderHook(() => useBatchedMessagesLookup('conv-1', [MSG_1.id], true), {
      wrapper,
    });
    expect(batched.result.current.get(MSG_1.id)?.text).toBe('Итог в чате');
    expect(api).toHaveBeenCalledTimes(1);
  });

  it('useBatchedMessagesLookup пишет корректный { items } в кэш, читаемый useMessagesLookup', async () => {
    vi.mocked(api).mockResolvedValue({ items: [MSG_1] });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: qc }, children);

    const batched = renderHook(() => useBatchedMessagesLookup('conv-1', [MSG_1.id], true), {
      wrapper,
    });
    await waitFor(() => expect(batched.result.current.get(MSG_1.id)?.text).toBe('Итог в чате'));

    const single = renderHook(() => useMessagesLookup('conv-1', [MSG_1.id], true), { wrapper });
    expect(single.result.current.data?.items[0]?.id).toBe(MSG_1.id);
    expect(api).toHaveBeenCalledTimes(1);
  });
});
