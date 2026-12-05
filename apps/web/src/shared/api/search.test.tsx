// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SearchRequest, SearchResponse } from '@nodus/contracts';

vi.mock('../api-client.js', () => ({ api: vi.fn() }));

import { api } from '../api-client.js';
import { searchFacets, useSearchHits } from './search.js';

const apiMock = vi.mocked(api);

const CONV_A = '11111111-1111-4111-8111-111111111111';
const CONV_B = '22222222-2222-4222-8222-222222222222';

/** Собирает минимальный валидный ответ `/api/v1/search` для проверки `placeholderData`. */
function makeResponse(overrides: Partial<SearchResponse> = {}): SearchResponse {
  return {
    items: [],
    nextCursor: 'cursor-2',
    total: 66,
    totalCapped: false,
    facets: { types: { message: 66 } },
    hint: null,
    mode: 'instant',
    semanticAvailable: true,
    tookMs: 8,
    ...overrides,
  };
}

/** Создаёт обёртку с изолированным `QueryClient` на один тест. */
function createWrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

/**
 * Поведенческие тесты `useSearchHits` (#1264):
 * - при `enabled: false` (очистка поля) `placeholderData` обнуляется — старые фасеты и `hasNextPage` не залипают;
 * - при смене `conversationId` `placeholderData` обнуляется — данные прошлой беседы не протекают;
 * - при изменении `q` в той же области `placeholderData` удерживает прежнюю выдачу без мигания.
 */
describe('useSearchHits — условный placeholderData (#1264)', () => {
  beforeEach(() => {
    apiMock.mockReset();
  });

  it('при выключении enabled сбрасывает data, фасеты и hasNextPage', async () => {
    apiMock.mockResolvedValue(makeResponse() as never);
    const reqA: SearchRequest = { q: 'всем ку', mode: 'instant', sort: 'relevance', limit: 20 };
    const reqEmpty: SearchRequest = { q: '', mode: 'instant', sort: 'relevance', limit: 20 };

    const { result, rerender } = renderHook(({ req, enabled }) => useSearchHits(req, { enabled }), {
      initialProps: { req: reqA, enabled: true },
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(searchFacets(result.current.data)).toEqual({ message: 66 });
    expect(result.current.hasNextPage).toBe(true);

    rerender({ req: reqEmpty, enabled: false });
    expect(result.current.data).toBeUndefined();
    expect(searchFacets(result.current.data)).toEqual({});
    expect(result.current.hasNextPage).toBe(false);
  });

  it('при смене conversationId сбрасывает placeholderData, а в той же беседе удерживает', async () => {
    let resolveSecond!: (value: SearchResponse) => void;
    apiMock
      .mockResolvedValueOnce(makeResponse({ total: 5, facets: { types: { message: 5 } } }) as never)
      .mockImplementationOnce(
        () =>
          new Promise<SearchResponse>((r) => {
            resolveSecond = r;
          }) as never,
      )
      .mockImplementationOnce(() => new Promise<SearchResponse>(() => {}) as never);

    const req1: SearchRequest = {
      q: 'смета',
      mode: 'instant',
      types: ['message'],
      conversationId: CONV_A,
      sort: 'newest',
      limit: 20,
    };
    const req2: SearchRequest = { ...req1, q: 'смета 2' };
    const reqOtherConv: SearchRequest = { ...req1, conversationId: CONV_B };

    const { result, rerender } = renderHook(({ req }) => useSearchHits(req, { enabled: true }), {
      initialProps: { req: req1 },
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.data?.pages[0]?.total).toBe(5));

    // В той же беседе при смене текста старые данные удерживаются как placeholderData.
    rerender({ req: req2 });
    expect(result.current.isPlaceholderData).toBe(true);
    expect(result.current.data?.pages[0]?.total).toBe(5);
    resolveSecond(makeResponse({ total: 2 }));
    await waitFor(() => expect(result.current.isPlaceholderData).toBe(false));

    // При смене беседы placeholderData от прошлой беседы не передаётся.
    rerender({ req: reqOtherConv });
    expect(result.current.data).toBeUndefined();
    expect(result.current.isPlaceholderData).toBe(false);
  });
});
