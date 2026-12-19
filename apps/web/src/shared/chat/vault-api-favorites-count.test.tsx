// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import {
  QueryClient,
  QueryClientProvider,
  type QueryClientProviderProps,
} from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import type { FavoriteSources } from '@nodus/contracts';

import { favoriteSourcesKey, useConversationFavoritesCount } from './vault-api.js';

function makeWrapper(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(
      QueryClientProvider,
      { client } satisfies QueryClientProviderProps,
      children,
    );
  };
}

describe('useConversationFavoritesCount (#1691)', () => {
  it('возвращает точный счётчик беседы из кэша источников и 0 для остальных', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const data: FavoriteSources = {
      notes: { count: 0, lastAt: null },
      sources: [
        {
          conversationId: 'c-1',
          title: 'Чат 1',
          conversationType: 'group',
          lastFavoritedAt: '2026-12-18T10:00:00.000Z',
          count: 4,
        },
      ],
      counts: { image: 0, video: 0, audio: 0, document: 0, link: 0 },
    };
    client.setQueryData(favoriteSourcesKey, data);

    const hit = renderHook(() => useConversationFavoritesCount('c-1', false), {
      wrapper: makeWrapper(client),
    });
    expect(hit.result.current).toBe(4);

    const miss = renderHook(() => useConversationFavoritesCount('c-2', false), {
      wrapper: makeWrapper(client),
    });
    expect(miss.result.current).toBe(0);

    const empty = renderHook(() => useConversationFavoritesCount(null, false), {
      wrapper: makeWrapper(client),
    });
    expect(empty.result.current).toBe(0);
  });
});
