import { describe, expect, it, vi } from 'vitest';

import {
  runExtPageWithLayoutFallback,
  runPaginatedWithLayoutFallback,
  runQueryListWithLayoutFallback,
  runWithLayoutFallback,
} from './layout-fallback.helper.js';

describe('layout-fallback.helper', () => {
  describe('runWithLayoutFallback', () => {
    it('не делает повторный запрос, если исходный поиск вернул результаты', async () => {
      const run = vi.fn(async (q: string) => (q === 'привет' ? ['hit-1'] : []));

      const res = await runWithLayoutFallback('привет', run, (items) => items.length === 0);

      expect(res).toEqual({ result: ['hit-1'], effectiveQuery: 'привет', switched: false });
      expect(run).toHaveBeenCalledTimes(1);
    });

    it('делает fallback при пустой выдаче и возвращает переключённый запрос', async () => {
      const run = vi.fn(async (q: string) => (q === 'a.puz' ? ['hit-puz'] : []));

      const res = await runWithLayoutFallback('фюзгя', run, (items) => items.length === 0);

      expect(res).toEqual({ result: ['hit-puz'], effectiveQuery: 'a.puz', switched: true });
      expect(run).toHaveBeenNthCalledWith(1, 'фюзгя');
      expect(run).toHaveBeenNthCalledWith(2, 'a.puz');
    });

    it('не делает fallback для цифр и пустых строк', async () => {
      const run = vi.fn(async () => [] as string[]);

      const digits = await runWithLayoutFallback('12345', run, (items) => items.length === 0);
      expect(digits.switched).toBe(false);
      expect(run).toHaveBeenCalledTimes(1);

      const empty = await runWithLayoutFallback('   ', run, (items) => items.length === 0);
      expect(empty.switched).toBe(false);
      expect(run).toHaveBeenCalledTimes(2);
    });

    it('возвращает исходный пустой результат с switched=false, если обе раскладки пусты', async () => {
      const firstResult = { items: [] as string[], meta: 'first' };
      const secondResult = { items: [] as string[], meta: 'second' };
      const run = vi.fn(async (q: string) => (q === 'тщв' ? firstResult : secondResult));

      const res = await runWithLayoutFallback('тщв', run, (r) => r.items.length === 0);

      expect(res).toEqual({ result: firstResult, effectiveQuery: 'тщв', switched: false });
    });

    it('не запускает fallback-вызов при отменённом AbortSignal', async () => {
      const controller = new AbortController();
      const run = vi.fn(async () => {
        controller.abort();
        return [] as string[];
      });

      const res = await runWithLayoutFallback(
        'тщв',
        run,
        (items) => items.length === 0,
        controller.signal,
      );

      expect(res).toEqual({ result: [], effectiveQuery: 'тщв', switched: false });
      expect(run).toHaveBeenCalledTimes(1);
    });
  });

  describe('runPaginatedWithLayoutFallback', () => {
    it('выполняет fallback на первой странице (!hasCursor)', async () => {
      const run = vi.fn(async (q: string) => (q === 'nod' ? ['row-1'] : []));

      const res = await runPaginatedWithLayoutFallback(
        'тщв',
        false,
        run,
        (items) => items.length === 0,
      );

      expect(res).toEqual({ result: ['row-1'], effectiveQuery: 'nod', switched: true });
      expect(run).toHaveBeenCalledTimes(2);
    });

    it('догружает 2-ю страницу (hasCursor=true), если probe подтвердил 0 записей по исходному запросу', async () => {
      const run = vi.fn(async (q: string) => (q === 'nod' ? ['page-2-row'] : []));
      const probe = vi.fn(async () => false);

      const res = await runPaginatedWithLayoutFallback(
        'тщв',
        true,
        run,
        (items) => items.length === 0,
        probe,
      );

      expect(res).toEqual({ result: ['page-2-row'], effectiveQuery: 'nod', switched: true });
      expect(probe).toHaveBeenCalledWith('тщв', []);
    });

    it('блокирует fallback на 2-й странице, если по исходному запросу записи есть (конец обычной пагинации)', async () => {
      const run = vi.fn(async (q: string) => (q === 'yf' ? ['false-hit'] : []));
      const probe = vi.fn(async () => true);

      const res = await runPaginatedWithLayoutFallback(
        'на',
        true,
        run,
        (items) => items.length === 0,
        probe,
      );

      expect(res).toEqual({ result: [], effectiveQuery: 'на', switched: false });
      expect(run).toHaveBeenCalledTimes(1);
      expect(probe).toHaveBeenCalledWith('на', []);
    });

    it('блокирует fallback на 2-й странице, если probe не передан', async () => {
      const run = vi.fn(async () => [] as string[]);

      const res = await runPaginatedWithLayoutFallback(
        'тщв',
        true,
        run,
        (items) => items.length === 0,
      );

      expect(res).toEqual({ result: [], effectiveQuery: 'тщв', switched: false });
      expect(run).toHaveBeenCalledTimes(1);
    });
  });

  describe('runExtPageWithLayoutFallback и runQueryListWithLayoutFallback', () => {
    it('runExtPageWithLayoutFallback пересчитывает page, groups и totals при fallback и защищает cursor через probe', async () => {
      const loadPage = vi.fn(async (w: string) => ({ ids: w === 'nod' ? ['1'] : [] }));
      const loadGroups = vi.fn(async (w: string) => (w === 'nod' ? ['g1'] : []));
      const loadTotals = vi.fn(async (w: string) => (w === 'nod' ? 1 : 0));
      const probePage = vi.fn(async () => ({ ids: [] as string[] }));

      const res = await runExtPageWithLayoutFallback({
        search: 'тщв',
        hasCursor: false,
        buildWhere: (s) => s ?? '',
        loadPage,
        loadGroups,
        loadTotals,
        probePage,
      });
      expect(res).toEqual({ page: { ids: ['1'] }, groupsRow: ['g1'], totalsRow: 1 });
      expect(loadPage).toHaveBeenCalledTimes(2);
      expect(loadGroups).toHaveBeenCalledTimes(2);
      expect(loadTotals).toHaveBeenCalledTimes(2);
    });

    it('runQueryListWithLayoutFallback выполняет fallback по q и probe с limit=1 при cursor', async () => {
      const load = vi.fn(async (q: { q?: string; cursor?: string; limit?: number }) =>
        q.q === 'nod' ? { items: ['a'] } : { items: [] },
      );

      const first = await runQueryListWithLayoutFallback({ q: 'тщв', limit: 20 }, load);
      expect(first.items).toEqual(['a']);

      load.mockClear();
      const page2 = await runQueryListWithLayoutFallback(
        { q: 'тщв', cursor: 'c1', limit: 20 },
        load,
      );
      expect(page2.items).toEqual(['a']);
      expect(load).toHaveBeenNthCalledWith(2, { q: 'тщв', cursor: undefined, limit: 1 });
    });
    it('runQueryListWithLayoutFallback использует totalCount без лишнего probe на 2-й странице', async () => {
      const loadZero = vi.fn(async (q: { q?: string; cursor?: string; limit?: number }) =>
        q.q === 'nod' ? { items: ['p2'], totalCount: 3 } : { items: [], totalCount: 0 },
      );
      const fallbackPage2 = await runQueryListWithLayoutFallback(
        { q: 'тщв', cursor: '20', limit: 20 },
        loadZero,
      );
      expect(fallbackPage2.items).toEqual(['p2']);
      // Без probe: ровно 2 вызова (исходный и fallback).
      expect(loadZero).toHaveBeenCalledTimes(2);

      const loadStale = vi.fn(async () => ({ items: [] as string[], totalCount: 5 }));
      const staleEnd = await runQueryListWithLayoutFallback(
        { q: 'на', cursor: '20', limit: 20 },
        loadStale,
      );
      expect(staleEnd.items).toEqual([]);
      // totalCount > 0 сразу показывает, что исходный запрос непуст → ровно 1 вызов.
      expect(loadStale).toHaveBeenCalledTimes(1);
    });
  });
});
