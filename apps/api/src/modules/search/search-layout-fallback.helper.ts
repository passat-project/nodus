import { ErrorCode, getLayoutFallbackQuery, type SearchSourceType } from '@nodus/contracts';

import { DomainException } from '../../core/errors/domain-exception.js';
import type { CounterpartyReader } from '../crm/ports/counterparty-reader.port.js';
import type { SearchSqlParams } from './search-query.sql.js';
import type { SearchRepository, SearchResultPage } from './search.repository.js';
import { digitsOf, likePrefixPattern } from './search-text.js';

/** Зависимости для выполнения fallback-поиска в переключённой раскладке (#1807). */
export interface SearchLayoutFallbackDeps {
  repo: SearchRepository;
  counterparties: CounterpartyReader;
}

/** Результат успешного fallback-поиска по переключённой раскладке. */
export interface SearchLayoutFallbackMatch {
  page: SearchResultPage;
  counts: Map<SearchSourceType, number>;
  correctedQuery: string;
}

/** Считает суммарное количество совпадений по указанным типам. */
export function sumFacetCounts(
  counts: ReadonlyMap<SearchSourceType, number>,
  types: readonly SearchSourceType[],
): number {
  return types.reduce((sum, type) => sum + (counts.get(type) ?? 0), 0);
}

/**
 * Пробует выполнить `instant`-поиск в переключённой раскладке клавиатуры (`QWERTY ↔ ЙЦУКЕН`),
 * когда исходный запрос дал `0` совпадений по всем доступным типам (или оказался стоп-словами).
 *
 * Особенности:
 * - Не запускается при отменённом `AbortSignal` или неконвертируемом запросе (цифры/даты).
 * - Пересчитывает все производные запроса: `likePrefix`, `digits` (`GG-123` → `ПП-123`) и `counterpartyIds`.
 * - Таймаут fallback-запроса (`SEARCH_TIMEOUT`) мягко подавляется, чтобы никогда не подменять
 *   исходную пустую выдачу ошибкой 504.
 */
export async function trySearchLayoutFallback(
  deps: SearchLayoutFallbackDeps,
  baseParams: SearchSqlParams,
  needCounterparties: boolean,
  signal?: AbortSignal,
  opts?: { skipConversationSubstring?: boolean },
): Promise<SearchLayoutFallbackMatch | null> {
  if (signal?.aborted) return null;
  const flipped = getLayoutFallbackQuery(baseParams.q);
  if (!flipped) return null;

  const [flippedHasTerms, counterpartyIds] = await Promise.all([
    deps.repo.hasSearchTerms(flipped),
    needCounterparties ? deps.counterparties.searchIds(flipped, 20) : Promise.resolve([]),
  ]);
  if (!flippedHasTerms || signal?.aborted) return null;

  const fallbackParams: SearchSqlParams = {
    ...baseParams,
    q: flipped,
    likePrefix: likePrefixPattern(flipped),
    digits: digitsOf(flipped),
    counterpartyIds,
  };

  let page: SearchResultPage;
  try {
    page = await deps.repo.search(fallbackParams);
  } catch (error) {
    if (error instanceof DomainException && error.code === ErrorCode.SEARCH_TIMEOUT) {
      return null;
    }
    throw error;
  }

  let counts = new Map(page.counts.map((row) => [row.source_type, row.cnt]));
  if (
    !opts?.skipConversationSubstring &&
    sumFacetCounts(counts, baseParams.enabledTypes) === 0 &&
    baseParams.conversationId &&
    deps.repo.searchConversationSubstring &&
    !signal?.aborted
  ) {
    const flippedHasExact = deps.repo.hasExactSearchTerms
      ? await deps.repo.hasExactSearchTerms(flipped)
      : true;
    if (flippedHasExact && !signal?.aborted) {
      try {
        const subPage = await deps.repo.searchConversationSubstring(fallbackParams);
        const subCounts = new Map(subPage.counts.map((row) => [row.source_type, row.cnt]));
        if (sumFacetCounts(subCounts, baseParams.enabledTypes) > 0) {
          page = subPage;
          counts = subCounts;
        }
      } catch (error) {
        if (!(error instanceof DomainException && error.code === ErrorCode.SEARCH_TIMEOUT)) {
          throw error;
        }
      }
    }
  }
  if (sumFacetCounts(counts, baseParams.enabledTypes) === 0) return null;

  return { page, counts, correctedQuery: flipped };
}
