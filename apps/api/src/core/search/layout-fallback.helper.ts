import { getLayoutFallbackQuery } from '@nodus/contracts';

/** Результат выполнения поиска с возможным fallback по раскладке клавиатуры (#1807). */
export interface LayoutFallbackResult<T> {
  /** Фактические данные ответа. */
  result: T;
  /** Фактически использованная строка запроса (`undefined`, если исходный запрос был пуст). */
  effectiveQuery: string | undefined;
  /** `true`, если выдача сформирована по переключённой раскладке. */
  switched: boolean;
}

/**
 * Выполняет некурсорный поисковый запрос с автоматическим fallback по раскладке
 * клавиатуры (`QWERTY ↔ ЙЦУКЕН`), только если исходный запрос вернул пустой результат.
 *
 * На обычных успешных запросах выполняется ровно один вызов `run` (нулевой overhead).
 * При сработавшем `signal` повторный fallback-запрос не запускается.
 */
export async function runWithLayoutFallback<T>(
  query: string | undefined,
  run: (effectiveQuery: string) => Promise<T>,
  isEmpty: (result: T) => boolean,
  signal?: AbortSignal,
): Promise<LayoutFallbackResult<T>> {
  const trimmed = query?.trim();
  if (!trimmed) {
    const result = await run(query ?? '');
    return { result, effectiveQuery: query, switched: false };
  }

  const first = await run(trimmed);
  if (!isEmpty(first) || signal?.aborted) {
    return { result: first, effectiveQuery: trimmed, switched: false };
  }

  const flipped = getLayoutFallbackQuery(trimmed);
  if (!flipped) {
    return { result: first, effectiveQuery: trimmed, switched: false };
  }

  const fallback = await run(flipped);
  if (isEmpty(fallback)) {
    return { result: first, effectiveQuery: trimmed, switched: false };
  }

  return { result: fallback, effectiveQuery: flipped, switched: true };
}

/**
 * Выполняет курсорный поисковый запрос с fallback по раскладке клавиатуры (#1807),
 * не меняя формат курсоров и не вызывая ложных срабатываний на конце пагинации.
 *
 * - Первая страница (`!hasCursor`): `run(q)` → при пустой выдаче `run(flipped)`.
 * - Вторая и следующие страницы (`hasCursor`): `run(q)` → только если страница пуста,
 *   проверяет `probeOriginalHasAny(originalQuery, firstResult)`:
 *   если по исходному `q` в базе действительно 0 записей (значит 1-я страница была
 *   отдана из fallback), безопасно догружает страницу через `run(flipped)`.
 */
export async function runPaginatedWithLayoutFallback<T>(
  query: string | undefined,
  hasCursor: boolean,
  run: (effectiveQuery: string) => Promise<T>,
  isEmpty: (result: T) => boolean,
  probeOriginalHasAny?: (originalQuery: string, firstResult: T) => Promise<boolean> | boolean,
): Promise<LayoutFallbackResult<T>> {
  const trimmed = query?.trim();
  if (!trimmed) {
    const result = await run(query ?? '');
    return { result, effectiveQuery: query, switched: false };
  }

  const first = await run(trimmed);
  if (!isEmpty(first)) {
    return { result: first, effectiveQuery: trimmed, switched: false };
  }

  const flipped = getLayoutFallbackQuery(trimmed);
  if (!flipped) {
    return { result: first, effectiveQuery: trimmed, switched: false };
  }

  // На 2-й+ странице fallback допустим только если по исходному запросу записей нет вообще.
  if (hasCursor) {
    if (!probeOriginalHasAny) {
      return { result: first, effectiveQuery: trimmed, switched: false };
    }
    const originalHasAny = await probeOriginalHasAny(trimmed, first);
    if (originalHasAny) {
      return { result: first, effectiveQuery: trimmed, switched: false };
    }
  }

  const fallback = await run(flipped);
  if (isEmpty(fallback)) {
    return { result: first, effectiveQuery: trimmed, switched: false };
  }

  return { result: fallback, effectiveQuery: flipped, switched: true };
}

/**
 * Общая обёртка для ext-списков (`tasks-ext`, `letters-ext`, `registries`), где на первой странице
 * параллельно считаются `page`, `groups` и `totals` по единому `where` (#1807).
 * При пустой выдаче пересчитывает страницу и агрегаты вместе по переключённой раскладке.
 */
export async function runExtPageWithLayoutFallback<
  W,
  P extends { ids: readonly unknown[] },
  G,
  T,
>(opts: {
  search: string | undefined;
  hasCursor: boolean;
  buildWhere: (search: string | undefined) => W | Promise<W>;
  loadPage: (where: W) => Promise<P>;
  loadGroups: (where: W) => Promise<G | null>;
  loadTotals: (where: W) => Promise<T | null>;
  probePage: (where: W) => Promise<P>;
}): Promise<{ page: P; groupsRow: G | null; totalsRow: T | null }> {
  const { result } = await runPaginatedWithLayoutFallback(
    opts.search,
    opts.hasCursor,
    async (effectiveSearch) => {
      const where = await opts.buildWhere(effectiveSearch || undefined);
      const [page, groupsRow, totalsRow] = await Promise.all([
        opts.loadPage(where),
        opts.loadGroups(where),
        opts.loadTotals(where),
      ]);
      return { page, groupsRow, totalsRow };
    },
    (res) => res.page.ids.length === 0,
    async (originalSearch) => {
      const where = await opts.buildWhere(originalSearch);
      return (await opts.probePage(where)).ids.length > 0;
    },
  );
  return result;
}

/**
 * Обёртка для курсорных списков с query-объектом `{ q?, cursor?, limit? }` и ответом `{ items, totalCount? }` (#1807).
 * Если репозиторий уже вернул `totalCount` по всей выборке (как `StorageQueryRepository.listFiles`/`listTrash`),
 * на 2-й+ странице probe-запрос не выполняется (0 лишних SQL-сканов).
 */
export async function runQueryListWithLayoutFallback<
  Q extends { q?: string; cursor?: string; limit?: number },
  R extends { items: readonly unknown[]; totalCount?: number },
>(query: Q, load: (q: Q) => Promise<R>): Promise<R> {
  const { result } = await runPaginatedWithLayoutFallback(
    query.q,
    Boolean(query.cursor),
    (q) => load({ ...query, q: query.q ? q : undefined }),
    (res) => res.items.length === 0,
    (q, first) => {
      if (typeof first.totalCount === 'number') {
        return first.totalCount > 0;
      }
      return load({ ...query, q, cursor: undefined, limit: 1 }).then((r) => r.items.length > 0);
    },
  );
  return result;
}
