import {
  SEARCH_LIMITS,
  type AuthUser,
  type SearchMode,
  type SearchRequest,
  type SearchResponse,
  type SearchSourceType,
} from '@nodus/contracts';

import type { Prisma } from '../../generated/prisma/client.js';
import type { AiSearchInteractivePriority } from '../../core/ports/ai-search-priority-gate.port.js';
import type { CounterpartyReader } from '../crm/ports/counterparty-reader.port.js';
import type { SearchAnalyticsHint } from './search-analytics.repository.js';
import { encodeSearchCursor } from './search-cursor.js';
import { finishInstantSearchPage } from './search-instant.helper.js';
import { trySearchLayoutFallback } from './search-layout-fallback.helper.js';
import type { SearchSqlParams } from './search-query.sql.js';
import type { SearchRepository, SearchResultRow } from './search.repository.js';
import type { SearchSemanticService } from './search-semantic.service.js';

/** Базовый пустой ответ поиска с корректными полями режима и доступности semantic. */
export function buildEmptySearchBase(requestedMode: SearchMode, semanticAvailable: boolean) {
  const effectiveMode = requestedMode === 'semantic' && semanticAvailable ? 'semantic' : 'instant';
  return {
    items: [] as SearchResponse['items'],
    nextCursor: null as string | null,
    total: 0,
    totalCapped: false,
    facets: { types: {} as Record<string, number> },
    hint: null as SearchResponse['hint'],
    mode: effectiveMode as 'semantic' | 'instant',
    semanticAvailable,
    ...(requestedMode === 'semantic' && !semanticAvailable ? { degradedToInstant: true } : {}),
  };
}

/** Колбэки `SearchService` для финализации ответов из вынесенного semantic-хелпера. */
export interface SemanticBranchCallbacks {
  repo: SearchRepository;
  counterparties: CounterpartyReader;
  semantic?: SearchSemanticService;
  toHits: (
    actor: AuthUser,
    rows: readonly SearchResultRow[],
    query: string,
    enabledTypes: readonly SearchSourceType[],
    fileContextOpts: {
      parentVisibility?: Prisma.Sql;
      projectId?: string;
      excludeConfidential?: boolean;
      secretProjectIds?: readonly string[];
    },
  ) => Promise<SearchResponse['items']>;
  finish: (
    actor: AuthUser,
    request: SearchRequest,
    startedAt: number,
    response: Omit<SearchResponse, 'tookMs'>,
    analyticsHint?: SearchAnalyticsHint | null,
  ) => SearchResponse;
}

/**
 * Выполняет семантическую ветку `mode=semantic` с fallback раскладки (#1807) и защитой
 * от отмены запроса (`AbortSignal`). Возвращает `SearchResponse` либо `null` при деградации в instant.
 */
export async function runSemanticSearchBranch(
  cb: SemanticBranchCallbacks,
  ctx: {
    actor: AuthUser;
    request: SearchRequest;
    startedAt: number;
    baseSqlParams: SearchSqlParams;
    enabledTypes: readonly SearchSourceType[];
    types: readonly SearchSourceType[];
    semanticAvailable: boolean;
    needCounterparties: boolean;
    parentVisibility?: Prisma.Sql;
    effectiveExcludeConfidential: boolean;
    secretProjectIds: readonly string[];
    emptyBase: ReturnType<typeof buildEmptySearchBase>;
    signal?: AbortSignal;
    priority: AiSearchInteractivePriority;
  },
): Promise<SearchResponse | null> {
  if (!cb.semantic || !ctx.semanticAvailable) return null;
  const semanticOutcome = await cb.semantic.search(ctx.baseSqlParams, ctx.signal, ctx.priority);
  if (ctx.signal?.aborted) {
    return { ...ctx.emptyBase, mode: 'semantic', tookMs: Math.max(0, Date.now() - ctx.startedAt) };
  }
  if (semanticOutcome.degraded) return null;

  const semanticTotalAllTypes = ctx.enabledTypes.reduce(
    (sum, type) => sum + (semanticOutcome.facetCounts[type] ?? 0),
    0,
  );
  if (semanticTotalAllTypes === 0) {
    const fallback = await trySearchLayoutFallback(
      { repo: cb.repo, counterparties: cb.counterparties },
      ctx.baseSqlParams,
      ctx.needCounterparties,
      ctx.signal,
    );
    if (fallback) {
      return finishInstantSearchPage(cb, ctx.actor, ctx.request, ctx.startedAt, {
        page: fallback.page,
        counts: fallback.counts,
        enabledTypes: ctx.enabledTypes,
        types: ctx.types,
        effectiveQuery: fallback.correctedQuery,
        correctedQuery: fallback.correctedQuery,
        semanticAvailable: ctx.semanticAvailable,
        degradedToInstant: false,
        parentVisibility: ctx.parentVisibility,
        excludeConfidential: ctx.effectiveExcludeConfidential,
        secretProjectIds: ctx.secretProjectIds,
      });
    }
  }

  const rows = semanticOutcome.rows.slice(0, ctx.request.limit);
  const items = await cb.toHits(ctx.actor, rows, ctx.request.q, ctx.enabledTypes, {
    parentVisibility: ctx.parentVisibility,
    projectId: ctx.request.projectId,
    excludeConfidential: true,
    secretProjectIds: ctx.secretProjectIds,
  });
  return cb.finish(ctx.actor, ctx.request, ctx.startedAt, {
    items,
    nextCursor:
      semanticOutcome.rows.length > ctx.request.limit && rows.length > 0
        ? encodeSearchCursor(rows[rows.length - 1]!, ctx.request.sort)
        : null,
    total: Math.min(semanticOutcome.total, SEARCH_LIMITS.totalCap),
    totalCapped: semanticOutcome.total > SEARCH_LIMITS.totalCap,
    facets: { types: semanticOutcome.facetCounts },
    hint: null,
    mode: 'semantic',
    semanticAvailable: ctx.semanticAvailable,
  });
}
