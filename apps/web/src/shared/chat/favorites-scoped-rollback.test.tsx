// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import {
  QueryClient,
  QueryClientProvider,
  type QueryClientProviderProps,
} from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FavoriteCard } from '@nodus/contracts';

import {
  favoriteKeys,
  useAddFavorites,
  useRemoveFavorite,
  useUpdateFavorite,
} from './favorites-api.js';

const CONV = '11111111-1111-4111-8111-111111111111';
const MSG = '22222222-2222-4222-8222-222222222222';

function makeWrapper(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(
      QueryClientProvider,
      { client } satisfies QueryClientProviderProps,
      children,
    );
  };
}

function makeCard(labels: string[] = ['⭐']): FavoriteCard {
  return {
    messageId: MSG,
    conversationId: CONV,
    conversationTitle: 'Проект «Школа»',
    conversationType: 'group',
    threadRootId: null,
    author: { id: 'a-1', displayName: 'Анна Смирнова', avatarUrl: null },
    text: 'текст оригинала',
    attachments: [],
    editedAt: null,
    deletedAt: null,
    urgent: false,
    obliterated: false,
    createdAt: '2026-10-04T10:00:00Z',
    labels,
    favoritedAt: '2026-10-04T10:05:00Z',
  };
}

function failFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify({ code: 'INTERNAL_ERROR', message: 'fail' }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    ),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('откат оптимистичных мутаций для favoriteKeys.list({ conversationId }) (#1691)', () => {
  it('useRemoveFavorite возвращает карточку в кэш беседы при ошибке 500', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const scopedKey = favoriteKeys.list({ conversationId: CONV });
    client.setQueryData(scopedKey, {
      pages: [{ items: [makeCard()], nextCursor: null }],
      pageParams: [null],
    });
    failFetch();

    const { result } = renderHook(() => useRemoveFavorite(), { wrapper: makeWrapper(client) });
    await act(async () => {
      result.current.mutate(MSG);
    });
    await waitFor(() => expect(result.current.isError).toBe(true));

    const after = client.getQueryData(scopedKey) as { pages: { items: FavoriteCard[] }[] };
    expect(after.pages[0]!.items).toHaveLength(1);
    expect(after.pages[0]!.items[0]!.messageId).toBe(MSG);
  });

  it('useUpdateFavorite возвращает прежние метки в кэше беседы при ошибке 500', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const scopedKey = favoriteKeys.list({ conversationId: CONV });
    client.setQueryData(scopedKey, {
      pages: [{ items: [makeCard(['⭐'])], nextCursor: null }],
      pageParams: [null],
    });
    failFetch();

    const { result } = renderHook(() => useUpdateFavorite(), { wrapper: makeWrapper(client) });
    await act(async () => {
      result.current.mutate({ messageId: MSG, body: { labels: ['⭐', '✅'] } });
    });
    await waitFor(() => expect(result.current.isError).toBe(true));

    const after = client.getQueryData(scopedKey) as { pages: { items: FavoriteCard[] }[] };
    expect(after.pages[0]!.items[0]!.labels).toEqual(['⭐']);
  });

  it('useAddFavorites откатывает кэш беседы при ошибке 500', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const scopedKey = favoriteKeys.list({ conversationId: CONV });
    client.setQueryData(scopedKey, {
      pages: [{ items: [makeCard()], nextCursor: null }],
      pageParams: [null],
    });
    failFetch();

    const { result } = renderHook(() => useAddFavorites(), { wrapper: makeWrapper(client) });
    await act(async () => {
      result.current.mutate(['33333333-3333-4333-8333-333333333333']);
    });
    await waitFor(() => expect(result.current.isError).toBe(true));

    const after = client.getQueryData(scopedKey) as { pages: { items: FavoriteCard[] }[] };
    expect(after.pages[0]!.items).toHaveLength(1);
    expect(after.pages[0]!.items[0]!.messageId).toBe(MSG);
  });
});
