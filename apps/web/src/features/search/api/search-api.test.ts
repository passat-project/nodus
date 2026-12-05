import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InfiniteData } from '@tanstack/react-query';
import type { SearchHit, SearchResponse } from '@nodus/contracts';

import {
  SEARCH_SEMANTIC_PAGE_SIZE,
  searchHits,
  searchMeta,
  searchPath,
  searchRequestOf,
} from './search-api.js';

afterEach(() => {
  vi.useRealTimers();
});

describe('запрос поиска: стор → wire (#952, #1264)', () => {
  it('period переводится в from по локальному дню, types — строкой через запятую', () => {
    const request = searchRequestOf({
      q: '  труба  ',
      types: ['task', 'letter'],
      projectId: '40000000-0000-4000-8000-000000000001',
      period: 'week',
      sort: 'newest',
    });
    expect(request.q).toBe('труба');
    expect(request.types).toEqual(['task', 'letter']);
    expect(request.sort).toBe('newest');
    expect(request.from).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const params = new URLSearchParams(searchPath(request).split('?')[1]);
    expect(params.get('types')).toBe('task,letter');
    expect(params.get('projectId')).toBe('40000000-0000-4000-8000-000000000001');
    expect(params.get('sort')).toBe('newest');
    expect(params.get('limit')).toBe('20');
  });

  it('без фильтров — только q, sort и limit', () => {
    const params = new URLSearchParams(searchPath(searchRequestOf({ q: 'смета' })).split('?')[1]);
    expect([...params.keys()].sort()).toEqual(['limit', 'q', 'sort']);
    expect(params.get('q')).toBe('смета');
    expect(params.get('from')).toBeNull();
  });

  it('cursor попадает в путь только при листании', () => {
    const request = searchRequestOf({ q: 'смета' });
    expect(searchPath({ ...request, cursor: '20' })).toContain('cursor=20');
  });

  it('mode=semantic передаёт limit=25 (весь топ реранкера за 1 запрос) и spaceIds (#1252, #1264)', () => {
    const spaceId = '50000000-0000-4000-8000-000000000001';
    const request = searchRequestOf({ q: 'пожарная', mode: 'semantic', spaceIds: [spaceId] });
    expect(request.limit).toBe(SEARCH_SEMANTIC_PAGE_SIZE);
    const params = new URLSearchParams(searchPath(request).split('?')[1]);
    expect(params.get('mode')).toBe('semantic');
    expect(params.get('limit')).toBe('25');
    expect(params.get('spaceIds')).toBe(spaceId);
  });

  it('period=day («Сегодня») вычисляет локальную сегодняшнюю дату (0 дней назад, #1264)', () => {
    vi.useFakeTimers();
    // 00:30 локального времени — в UTC+3 это ещё вчерашний UTC-день, но фильтр обязан брать локальное сегодня.
    vi.setSystemTime(new Date(2026, 11, 5, 0, 30, 0));
    const request = searchRequestOf({ q: 'смета', period: 'day' });
    expect(request.from).toBe('2026-12-05');
  });

  it('conversationId попадает в путь поиска внутри чата (#956)', () => {
    const request = {
      ...searchRequestOf({ q: 'смета', types: ['message'], sort: 'newest' }),
      conversationId: '8f1c1c1e-5a0f-4f2a-9d2e-3b7a6c1d0e11',
    };
    const params = new URLSearchParams(searchPath(request).split('?')[1]);
    expect(params.get('conversationId')).toBe('8f1c1c1e-5a0f-4f2a-9d2e-3b7a6c1d0e11');
    expect(params.get('types')).toBe('message');
  });

  it('страницы склеиваются без повторов type:id (граница курсора)', () => {
    const hit = (id: string, type: 'task' | 'letter') =>
      ({
        id,
        type,
        title: id,
        snippet: '',
        score: 0.5,
        match: 'exact',
        reasons: ['title'],
        sourceCreatedAt: '2026-11-10T09:00:00.000Z',
        meta: {},
      }) as unknown as SearchHit;
    const data = {
      pages: [
        { items: [hit('a', 'task'), hit('b', 'letter')] },
        { items: [hit('b', 'letter'), hit('c', 'task')] },
      ],
      pageParams: [null, 'cursor'],
    } as unknown as InfiniteData<SearchResponse>;
    expect(searchHits(data).map((item) => item.id)).toEqual(['a', 'b', 'c']);
  });

  it('searchMeta извлекает mode, semanticAvailable, degradedToInstant, total и tookMs (#1253)', () => {
    const data = {
      pages: [
        {
          items: [],
          nextCursor: null,
          total: 42,
          totalCapped: false,
          facets: { types: {} },
          tookMs: 310,
          hint: null,
          mode: 'semantic',
          semanticAvailable: true,
          degradedToInstant: true,
        },
      ],
      pageParams: [null],
    } as unknown as InfiniteData<SearchResponse>;
    expect(searchMeta(data)).toEqual({
      mode: 'semantic',
      semanticAvailable: true,
      degradedToInstant: true,
      total: 42,
      totalCapped: false,
      tookMs: 310,
    });
    expect(searchMeta(undefined)).toEqual({
      mode: 'instant',
      semanticAvailable: undefined,
      degradedToInstant: false,
      total: 0,
      totalCapped: false,
      tookMs: null,
    });

    // Деградация на второй странице также поднимает degradedToInstant (#1264).
    const multiPage = {
      pages: [
        {
          items: [],
          nextCursor: 'c2',
          total: 25,
          totalCapped: false,
          facets: { types: {} },
          tookMs: 120,
          hint: null,
          mode: 'semantic',
          semanticAvailable: true,
          degradedToInstant: false,
        },
        {
          items: [],
          nextCursor: null,
          total: 25,
          totalCapped: false,
          facets: { types: {} },
          tookMs: 40,
          hint: null,
          mode: 'instant',
          semanticAvailable: true,
          degradedToInstant: true,
        },
      ],
      pageParams: [null, 'c2'],
    } as unknown as InfiniteData<SearchResponse>;
    expect(searchMeta(multiPage).degradedToInstant).toBe(true);
  });
});
