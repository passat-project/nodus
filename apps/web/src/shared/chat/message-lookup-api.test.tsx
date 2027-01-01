// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, MessageLookupResult } from '@nodus/contracts';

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

const MSG_2 = {
  id: '22222222-2222-4222-8222-222222222222',
  conversationId: 'conv-1',
  text: 'Файл итога',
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

describe('useMessagesLookup — placeholderData (#2090)', () => {
  it('удерживает загруженные сообщения той же беседы при расширении ids и сбрасывает при смене беседы', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: queryClient }, children);

    let resolveSecond!: (value: MessageLookupResult) => void;
    vi.mocked(api)
      .mockResolvedValueOnce({ items: [MSG_1] })
      .mockImplementationOnce(
        () =>
          new Promise<MessageLookupResult>((resolve) => {
            resolveSecond = resolve;
          }),
      )
      .mockImplementationOnce(() => new Promise<MessageLookupResult>(() => {}));

    const { result, rerender } = renderHook(
      ({ convId, ids }: { convId: string; ids: string[] }) => useMessagesLookup(convId, ids, true),
      { wrapper, initialProps: { convId: 'conv-1', ids: [MSG_1.id] } },
    );

    await waitFor(() => expect(result.current.data?.items).toHaveLength(1));

    // Расширяем список id в той же беседе: пока новый запрос летит, старые сообщения удерживаются.
    rerender({ convId: 'conv-1', ids: [MSG_1.id, MSG_2.id] });
    expect(result.current.data?.items).toEqual([MSG_1]);

    // Новый ответ пришёл — список обновился.
    resolveSecond({ items: [MSG_1, MSG_2] });
    await waitFor(() => expect(result.current.data?.items).toHaveLength(2));

    // Смена беседы: данные прежней беседы не подмешиваются.
    rerender({ convId: 'conv-2', ids: ['33333333-3333-4333-8333-333333333333'] });
    expect(result.current.data).toBeUndefined();
  });
});
