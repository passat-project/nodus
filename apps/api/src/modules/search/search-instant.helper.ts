import {
  ErrorCode,
  SEARCH_LIMITS,
  type AuthUser,
  type SearchRequest,
  type SearchResponse,
  type SearchSourceType,
} from '@nodus/contracts';

import type { Prisma } from '../../generated/prisma/client.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import type { CounterpartyReader } from '../crm/ports/counterparty-reader.port.js';
import type {
  SearchAnalyticsHint,
  SearchAnalyticsRepository,
} from './search-analytics.repository.js';
import { encodeSearchCursor } from './search-cursor.js';
import { sumFacetCounts, trySearchLayoutFallback } from './search-layout-fallback.helper.js';
import type { SearchSqlParams } from './search-query.sql.js';
import type { SearchRepository, SearchResultPage, SearchResultRow } from './search.repository.js';
import type { buildEmptySearchBase } from './search-service-semantic.helper.js';

/** Аргументы финализации `instant`-страницы (основной или после автосмены раскладки). */
export interface FinishInstantPageArgs {
  page: SearchResultPage;
  counts: ReadonlyMap<SearchSourceType, number>;
  enabledTypes: readonly SearchSourceType[];
  types: readonly SearchSourceType[];
  effectiveQuery: string;
  correctedQuery?: string;
  semanticAvailable: boolean;
  degradedToInstant: boolean;
  parentVisibility?: Prisma.Sql;
  excludeConfidential?: boolean;
  secretProjectIds?: readonly string[];
}

/** Колбэки `SearchService`, используемые веткой `instant`-поиска. */
export interface InstantSearchCallbacks {
  repo: SearchRepository;
  counterparties: CounterpartyReader;
  analytics: SearchAnalyticsRepository;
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

/** Собирает ответ `instant`-выдачи (основной или после автосмены раскладки) и пишет аналитику. */
export async function finishInstantSearchPage(
  cb: Pick<InstantSearchCallbacks, 'toHits' | 'finish'>,
  actor: AuthUser,
  request: SearchRequest,
  startedAt: number,
  args: FinishInstantPageArgs,
): Promise<SearchResponse> {
  const matched = sumFacetCounts(args.counts, args.types);
  const rows = args.page.rows.slice(0, request.limit);
  const items = await cb.toHits(actor, rows, args.effectiveQuery, args.enabledTypes, {
    parentVisibility: args.parentVisibility,
    projectId: request.projectId,
    excludeConfidential: args.excludeConfidential,
    secretProjectIds: args.secretProjectIds,
  });

  return cb.finish(
    actor,
    request,
    startedAt,
    {
      items,
      nextCursor:
        args.page.rows.length > request.limit && rows.length > 0
          ? encodeSearchCursor(rows[rows.length - 1]!, request.sort)
          : null,
      total: Math.min(matched, SEARCH_LIMITS.totalCap),
      totalCapped: matched > SEARCH_LIMITS.totalCap,
      facets: {
        types: Object.fromEntries(
          args.enabledTypes.map((type) => [type, args.counts.get(type) ?? 0]),
        ),
      },
      hint: null,
      mode: 'instant',
      semanticAvailable: args.semanticAvailable,
      ...(args.degradedToInstant ? { degradedToInstant: true } : {}),
      ...(args.correctedQuery ? { correctedQuery: args.correctedQuery } : {}),
    },
    args.correctedQuery ? 'layout_switched' : undefined,
  );
}

/**
 * Выполняет ветку быстрого поиска `mode=instant` (включая проверку стоп-слов, таймаут-аналитику
 * и fallback переключения раскладки клавиатуры #1807).
 */
export async function runInstantSearchBranch(
  cb: InstantSearchCallbacks,
  ctx: {
    actor: AuthUser;
    request: SearchRequest;
    startedAt: number;
    instantParams: SearchSqlParams;
    instantHasTerms: boolean | null;
    instantHasExactTerms?: boolean | null;
    enabledTypes: readonly SearchSourceType[];
    types: readonly SearchSourceType[];
    semanticAvailable: boolean;
    degradedToInstant: boolean;
    needCounterparties: boolean;
    parentVisibility?: Prisma.Sql;
    effectiveExcludeConfidential: boolean;
    secretProjectIds: readonly string[];
    emptyBase: ReturnType<typeof buildEmptySearchBase>;
    signal?: AbortSignal;
  },
): Promise<SearchResponse> {
  const hasTerms = ctx.instantHasTerms ?? (await cb.repo.hasSearchTerms(ctx.request.q));
  if (!hasTerms) {
    const fallback = await trySearchLayoutFallback(
      { repo: cb.repo, counterparties: cb.counterparties },
      ctx.instantParams,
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
        degradedToInstant: ctx.degradedToInstant,
        parentVisibility: ctx.parentVisibility,
        excludeConfidential: ctx.effectiveExcludeConfidential,
        secretProjectIds: ctx.secretProjectIds,
      });
    }
    return cb.finish(ctx.actor, ctx.request, ctx.startedAt, {
      ...ctx.emptyBase,
      hint: 'stopwords',
      mode: 'instant',
      ...(ctx.degradedToInstant ? { degradedToInstant: true } : {}),
    });
  }

  let page: SearchResultPage;
  try {
    page = await cb.repo.search(ctx.instantParams);
  } catch (error) {
    if (error instanceof DomainException && error.code === ErrorCode.SEARCH_TIMEOUT) {
      cb.analytics.record(ctx.actor, ctx.request, {
        total: 0,
        tookMs: Math.max(0, Date.now() - ctx.startedAt),
        hint: 'timeout',
        mode: 'instant',
      });
    }
    throw error;
  }
  let counts = new Map(page.counts.map((row) => [row.source_type, row.cnt]));
  let effectiveQuery = ctx.request.q;
  let correctedQuery: string | undefined;

  if (sumFacetCounts(counts, ctx.enabledTypes) === 0) {
    const hasExactTerms =
      ctx.instantHasExactTerms ??
      (cb.repo.hasExactSearchTerms ? await cb.repo.hasExactSearchTerms(ctx.request.q) : true);

    // Запасной подстроковый поиск внутри одной беседы для значимых (не стоп-словных) запросов (#1964):
    // находит середину логина/email (`etrov` в `i.petrov@example.com`), фрагменты шифров и имён файлов.
    let substringTimedOut = false;
    if (
      ctx.request.conversationId &&
      hasExactTerms &&
      cb.repo.searchConversationSubstring &&
      !ctx.signal?.aborted
    ) {
      try {
        const subPage = await cb.repo.searchConversationSubstring(ctx.instantParams);
        const subCounts = new Map(subPage.counts.map((row) => [row.source_type, row.cnt]));
        if (sumFacetCounts(subCounts, ctx.enabledTypes) > 0) {
          page = subPage;
          counts = subCounts;
        }
      } catch (error) {
        if (error instanceof DomainException && error.code === ErrorCode.SEARCH_TIMEOUT) {
          substringTimedOut = true;
        } else {
          throw error;
        }
      }
    }

    if (sumFacetCounts(counts, ctx.enabledTypes) === 0) {
      const fallback = await trySearchLayoutFallback(
        { repo: cb.repo, counterparties: cb.counterparties },
        ctx.instantParams,
        ctx.needCounterparties,
        ctx.signal,
        { skipConversationSubstring: substringTimedOut },
      );
      if (fallback) {
        page = fallback.page;
        counts = fallback.counts;
        effectiveQuery = fallback.correctedQuery;
        correctedQuery = fallback.correctedQuery;
      }
    }

    // Если запрос состоял только из служебных слов длиной ≥ 3 (например, «так») и префиксный
    // FTS ничего не нашёл — возвращаем честную подсказку `stopwords`, а не безликое «Ничего не найдено» (#1964).
    if (sumFacetCounts(counts, ctx.enabledTypes) === 0 && !hasExactTerms) {
      return cb.finish(ctx.actor, ctx.request, ctx.startedAt, {
        ...ctx.emptyBase,
        facets: {
          types: Object.fromEntries(ctx.enabledTypes.map((type) => [type, 0])),
        },
        hint: 'stopwords',
        mode: 'instant',
        ...(ctx.degradedToInstant ? { degradedToInstant: true } : {}),
      });
    }
  }

  return finishInstantSearchPage(cb, ctx.actor, ctx.request, ctx.startedAt, {
    page,
    counts,
    enabledTypes: ctx.enabledTypes,
    types: ctx.types,
    effectiveQuery,
    correctedQuery,
    semanticAvailable: ctx.semanticAvailable,
    degradedToInstant: ctx.degradedToInstant,
    parentVisibility: ctx.parentVisibility,
    excludeConfidential: ctx.effectiveExcludeConfidential,
    secretProjectIds: ctx.secretProjectIds,
  });
}
