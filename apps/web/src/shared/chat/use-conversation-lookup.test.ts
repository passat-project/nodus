// @vitest-environment jsdom
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConversationListItem, Paginated } from '@nodus/contracts';

import { api, ApiError } from '../api-client.js';
import { chatKeys } from './chat-keys.js';
import { useActiveConversation, useConversationLookup } from './chat-queries.js';

/**
 * #225, #1961: deep-link на беседу за пределами первой страницы списка — поиск по
 * страницам scope=all (по 100), а при отсутствии в списке — fallback
 * `GET /chat/conversations/:id` (тихий чат видимой задачи / «Лента» проекта).
 */

vi.mock('../api-client.js', () => ({
  api: vi.fn(),
  ApiError: class ApiError extends Error {
    constructor(
      public readonly code: string,
      message: string,
      public readonly status: number,
    ) {
      super(message);
    }
  },
}));

const conv = (id: string): ConversationListItem =>
  ({ id, type: 'group', title: id }) as ConversationListItem;

const page = (
  items: ConversationListItem[],
  nextCursor: string | null,
): Paginated<ConversationListItem> => ({ items, nextCursor });

function makeWrapper(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(QueryClientProvider, { client }, children);
  };
}

function renderLookup(
  id: string,
  enabled = true,
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  return renderHook(() => useConversationLookup(id, enabled), {
    wrapper: makeWrapper(client),
  });
}

describe('useConversationLookup (#225, #1961)', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('находит беседу за один прямой O(1)-запрос GET /chat/conversations/:id без пагинации списка', async () => {
    vi.mocked(api).mockResolvedValueOnce(conv('target'));
    const { result } = renderLookup('target');

    await waitFor(() => expect(result.current.data?.id).toBe('target'));
    expect(vi.mocked(api)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api)).toHaveBeenCalledWith('/chat/conversations/target');
  });

  it('прямой GET отдаёт 404 или 400 — null', async () => {
    vi.mocked(api).mockRejectedValueOnce(new ApiError('NOT_FOUND', 'Not found', 404));
    const { result } = renderLookup('target');

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toBeNull();
    expect(vi.mocked(api)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api)).toHaveBeenCalledWith('/chat/conversations/target');
  });

  it('тихий чат задачи (readOnly) резолвится через GET /chat/conversations/:id и не дописывается в список «моих» (#1961)', async () => {
    const quiet = { ...conv('target'), type: 'task' as const, readOnly: true, canJoin: true };
    vi.mocked(api).mockResolvedValueOnce(quiet);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(chatKeys.conversations(), page([conv('a')], null));
    const { result } = renderLookup('target', true, client);

    await waitFor(() => expect(result.current.data?.id).toBe('target'));
    expect(result.current.data?.readOnly).toBe(true);
    const list = client.getQueryData<Paginated<ConversationListItem>>(chatKeys.conversations());
    expect(list?.items.map((c) => c.id)).toEqual(['a']);
  });

  it('найденная «своя» беседа дописывается в первую страницу списка', async () => {
    vi.mocked(api).mockResolvedValueOnce(conv('target'));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(chatKeys.conversations(), page([conv('a')], 'c1'));
    const { result } = renderLookup('target', true, client);

    await waitFor(() => expect(result.current.data?.id).toBe('target'));
    const list = client.getQueryData<Paginated<ConversationListItem>>(chatKeys.conversations());
    expect(list?.items.map((c) => c.id)).toEqual(['a', 'target']);
  });

  it('при уже загруженной беседе запрос не уходит', () => {
    const { result } = renderLookup('target', false);
    expect(result.current.fetchStatus).toBe('idle');
    expect(api).not.toHaveBeenCalled();
  });
});

describe('useActiveConversation (#225)', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  function renderActive(
    id: string,
    tabItems: ConversationListItem[],
    loaded: ConversationListItem[] | undefined,
    listReady = true,
  ) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return {
      client,
      ...renderHook(() => useActiveConversation(id, tabItems, loaded, listReady), {
        wrapper: makeWrapper(client),
      }),
    };
  }

  it('беседа из вкладки — сразу, без запроса', () => {
    const { result } = renderActive('a', [conv('a')], undefined);
    expect(result.current?.id).toBe('a');
    expect(api).not.toHaveBeenCalled();
  });

  it('беседа из первой страницы scope=all — без запроса', () => {
    const { result } = renderActive('a', [], [conv('a')]);
    expect(result.current?.id).toBe('a');
    expect(api).not.toHaveBeenCalled();
  });

  it('пока список не загрузился, поиск не стартует', () => {
    const { result } = renderActive('target', [], undefined, false);
    expect(result.current).toBeUndefined();
    expect(api).not.toHaveBeenCalled();
  });

  it('беседа за пределами загруженного — находится прямым запросом GET /:id', async () => {
    vi.mocked(api).mockResolvedValueOnce(conv('target'));
    const { result } = renderActive('target', [], []);
    await waitFor(() => expect(result.current?.id).toBe('target'));
  });

  it('после первого поиска повторный запрос не запускается', async () => {
    vi.mocked(api).mockResolvedValueOnce(conv('target'));
    let loaded: ConversationListItem[] = [];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result, rerender } = renderHook(
      () => useActiveConversation('target', [], loaded, true),
      { wrapper: makeWrapper(client) },
    );
    await waitFor(() => expect(result.current?.id).toBe('target'));

    // Список увидел дописанную строку — гейт закрылся.
    loaded = [conv('target')];
    rerender();
    // Рефеч списка снова потерял строку: без терминальности гейт false→true
    // запустил бы повторный запрос.
    client.setQueryData(chatKeys.conversations(), page([conv('a')], 'c1'));
    loaded = [];
    rerender();

    await waitFor(() => expect(result.current?.id).toBe('target'));
    expect(vi.mocked(api)).toHaveBeenCalledTimes(1);
  });

  it('смена id без ремаунта запускает поиск заново', async () => {
    vi.mocked(api).mockResolvedValueOnce(conv('target')).mockResolvedValueOnce(conv('other'));
    let id = 'target';
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result, rerender } = renderHook(() => useActiveConversation(id, [], [], true), {
      wrapper: makeWrapper(client),
    });
    await waitFor(() => expect(result.current?.id).toBe('target'));

    id = 'other';
    rerender();
    await waitFor(() => expect(result.current?.id).toBe('other'));
    expect(vi.mocked(api)).toHaveBeenCalledTimes(2);
  });

  it('после выпадения результата из кэша поиск повторяется', async () => {
    vi.mocked(api).mockResolvedValueOnce(conv('target')).mockResolvedValueOnce(conv('target'));
    const { result, client, rerender } = renderActive('target', [], []);
    await waitFor(() => expect(result.current?.id).toBe('target'));

    client.removeQueries({ queryKey: chatKeys.conversationLookup('target') });
    rerender();
    await waitFor(() => expect(vi.mocked(api)).toHaveBeenCalledTimes(2));
  });

  it('строка поиска возвращается в список после его рефеча', async () => {
    vi.mocked(api).mockResolvedValueOnce(conv('target'));
    let loaded: ConversationListItem[] = [];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result, rerender } = renderHook(
      () => useActiveConversation('target', [], loaded, true),
      { wrapper: makeWrapper(client) },
    );
    await waitFor(() => expect(result.current?.id).toBe('target'));

    // Список перезапросился и потерял дописанную строку.
    client.setQueryData(chatKeys.conversations(), page([conv('a')], 'c1'));
    loaded = [];
    rerender();

    await waitFor(() => {
      const list = client.getQueryData<Paginated<ConversationListItem>>(chatKeys.conversations());
      expect(list?.items.map((c) => c.id)).toContain('target');
    });
  });
});
