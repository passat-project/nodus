import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InfiniteData } from '@tanstack/react-query';
import type { SearchHit, SearchResponse } from '@nodus/contracts';

import {
  periodToFrom,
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
  it('period переводится в ISO-момент локальной полуночи, types — строкой через запятую', () => {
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
    expect(request.from).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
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

  it('period=day («Сегодня») в 00:30 возвращает ISO-момент локальной полуночи (корректно в UTC+3 и UTC, #1264)', () => {
    vi.useFakeTimers();
    // 00:30 локального времени: в UTC+3 это ещё 21:30 предыдущего UTC-дня, поэтому
    // фильтр «Сегодня» передаёт точную локальную полночь в UTC (21:00Z при UTC+3), а не календарную дату.
    const halfPastMidnight = new Date(2026, 11, 5, 0, 30, 0);
    const localMidnight = new Date(2026, 11, 5, 0, 0, 0);
    vi.setSystemTime(halfPastMidnight);

    const request = searchRequestOf({ q: 'смета', period: 'day' });
    expect(request.from).toBe(localMidnight.toISOString());
    expect(periodToFrom('day', halfPastMidnight)).toBe(localMidnight.toISOString());
    expect(periodToFrom('any', halfPastMidnight)).toBeUndefined();

    // Сообщение из 00:15 локального «сегодня» попадает в интервал, а из 23:59 «вчера» — нет.
    const fromMs = Date.parse(request.from!);
    expect(new Date(2026, 11, 5, 0, 15, 0).getTime()).toBeGreaterThanOrEqual(fromMs);
    expect(new Date(2026, 11, 4, 23, 59, 59).getTime()).toBeLessThan(fromMs);
    // В Минске (UTC+3, offset = -180) локальная полночь 5 дек соответствует 2026-12-04T21:00:00.000Z.
    if (localMidnight.getTimezoneOffset() === -180) {
      expect(request.from).toBe('2026-12-04T21:00:00.000Z');
    }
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
      correctedQuery: null,
      total: 42,
      totalCapped: false,
      tookMs: 310,
    });
    expect(searchMeta(undefined)).toEqual({
      mode: 'instant',
      semanticAvailable: undefined,
      degradedToInstant: false,
      correctedQuery: null,
      total: 0,
      totalCapped: false,
      tookMs: null,
    });

    // Автосмена раскладки (#1807) пробрасывается из первой страницы в correctedQuery.
    const switched = {
      pages: [
        {
          items: [],
          nextCursor: null,
          total: 3,
          totalCapped: false,
          facets: { types: {} },
          tookMs: 12,
          hint: 'layout_switched',
          mode: 'instant',
          correctedQuery: 'a.puz',
        },
      ],
      pageParams: [null],
    } as unknown as InfiniteData<SearchResponse>;
    expect(searchMeta(switched).correctedQuery).toBe('a.puz');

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
