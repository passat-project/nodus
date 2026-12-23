import type { SearchMatchMeta, SearchMatchSource, SearchSourceType } from '@nodus/contracts';

import type { SearchSqlParams } from './search-query.sql.js';
import { docKeyOf } from './search-rrf.js';
import { applySemanticCursor, buildSemanticFacetCounts } from './search-semantic-helpers.js';
import type { SemanticDocRawRow } from './search-semantic.sql.js';
import { snippetAround } from './search-text.js';
import type { SearchCountRow, SearchRepository, SearchResultRow } from './search.repository.js';

/** TTL и потолок LRU-кэша эмбеддингов запроса (#1431): повторный запрос не ждёт GPU. */
const EMBED_CACHE_TTL_MS = 10 * 60_000;
const EMBED_CACHE_MAX = 500;
/** TTL и потолок кэша отранжированных ключей под курсор пагинации («Показать ещё», #1431). */
const RANKED_CACHE_TTL_MS = 2 * 60_000;
const RANKED_CACHE_MAX = 200;

/**
 * Лёгкий снимок отранжированного кандидата БЕЗ пользовательского контента
 * (`title`, `body`, `body_headline`, `payload` не кэшируются — при cache-hit
 * живые строки всегда дочитываются из `search_documents` с актуальным
 * `visibility.sql` и `doc.confidential = false`, исключая утечки, #1431).
 */
export interface RankedSemanticCacheItem {
  sourceType: SearchSourceType;
  sourceId: string;
  scoreInt: number;
  relevanceScore?: number;
  matchSource?: SearchMatchSource;
  matchMeta?: SearchMatchMeta;
  exactLeg: boolean;
  ftsLeg: boolean;
  trgmLeg: boolean;
  cpLeg: boolean;
  titleHit: boolean;
  bodyHit: boolean;
  numberHit: boolean;
}

/** Запись кэша отранжированных ключей семантической выдачи для пагинации по курсору. */
export interface RankedSemanticCacheEntry {
  items: RankedSemanticCacheItem[];
  lexCounts: SearchCountRow[];
}

/** Конвертирует отранжированные строки выдачи в безопасные ключи без пользовательского контента. */
export function toRankedSemanticCacheItems(
  rows: readonly SearchResultRow[],
): RankedSemanticCacheItem[] {
  return rows.map((row) => ({
    sourceType: row.source_type,
    sourceId: row.source_id,
    scoreInt: row.score_int,
    ...(row.relevance_score !== undefined ? { relevanceScore: row.relevance_score } : {}),
    ...(row.match_source !== undefined ? { matchSource: row.match_source } : {}),
    ...(row.match_meta !== undefined ? { matchMeta: row.match_meta } : {}),
    exactLeg: row.exact_leg,
    ftsLeg: row.fts_leg,
    trgmLeg: row.trgm_leg,
    cpLeg: row.cp_leg,
    titleHit: row.title_hit,
    bodyHit: row.body_hit,
    numberHit: row.number_hit,
  }));
}

/**
 * Собирает живые строки выдачи из закэшированных ключей и свежих строк `search_documents`,
 * уже прошедших `baseFilter` и `confidential = false` в БД (#1431).
 */
export function hydrateCachedSemanticRows(
  items: readonly RankedSemanticCacheItem[],
  liveDocs: readonly SemanticDocRawRow[],
  query: string,
): SearchResultRow[] {
  const liveByKey = new Map(liveDocs.map((raw) => [docKeyOf(raw.source_type, raw.source_id), raw]));
  const result: SearchResultRow[] = [];
  for (const meta of items) {
    const raw = liveByKey.get(docKeyOf(meta.sourceType, meta.sourceId));
    if (!raw) continue;
    result.push({
      source_type: raw.source_type,
      source_id: raw.source_id,
      title: raw.title,
      body: raw.body,
      payload: raw.payload,
      source_created_at: raw.source_created_at,
      author_id: raw.author_id,
      participant_ids: raw.participant_ids,
      score_int: meta.scoreInt,
      exact_leg: meta.exactLeg,
      fts_leg: meta.ftsLeg,
      trgm_leg: meta.trgmLeg,
      cp_leg: meta.cpLeg,
      title_hit: meta.titleHit,
      body_hit: meta.bodyHit,
      number_hit: meta.numberHit,
      recent_hit: raw.recent_hit,
      body_headline: raw.body ? snippetAround(raw.body, query) : '',
      ...(meta.relevanceScore !== undefined ? { relevance_score: meta.relevanceScore } : {}),
      ...(meta.matchSource !== undefined ? { match_source: meta.matchSource } : {}),
      ...(meta.matchMeta !== undefined ? { match_meta: meta.matchMeta } : {}),
    });
  }
  return result;
}

/**
 * Живая гидратация страницы пагинации из кэша отранжированных ключей (#1431):
 * одним коротким SQL проверяет актуальный ACL и `confidential = false` в БД,
 * отсекая удалённые или ставшие недоступными документы без повторного прогона GPU.
 */
export async function buildCachedSemanticOutcome(
  repo: Pick<SearchRepository, 'findSemanticDocsByKeys'>,
  params: SearchSqlParams,
  cached: RankedSemanticCacheEntry,
): Promise<{
  degraded: false;
  rows: SearchResultRow[];
  total: number;
  facetCounts: Record<string, number>;
}> {
  if (cached.items.length === 0) {
    return {
      degraded: false,
      rows: [],
      total: 0,
      facetCounts: buildSemanticFacetCounts(
        params.enabledTypes,
        params.types,
        [],
        cached.lexCounts,
      ),
    };
  }
  const liveDocs = await repo.findSemanticDocsByKeys(
    { ...params, excludeConfidential: true },
    cached.items.map((item) => ({ sourceType: item.sourceType, sourceId: item.sourceId })),
  );
  const liveItems = hydrateCachedSemanticRows(cached.items, liveDocs, params.q);
  return {
    degraded: false,
    rows: applySemanticCursor(liveItems, params.cursor, params.sort, params.limit),
    total: liveItems.length,
    facetCounts: buildSemanticFacetCounts(
      params.enabledTypes,
      params.types,
      liveItems,
      cached.lexCounts,
    ),
  };
}

/**
 * In-memory LRU-кэш гибридного поиска (#1431):
 * - эмбеддинги запросов (10 мин, до 500 шт.) экономят GPU на повторных и одинаковых запросах;
 * - отранжированный список ключей под курсор пагинации (2 мин, до 200 шт.) избавляет от повторного
 *   прогона GPU/HNSW/кросс-энкодера при «Показать ещё», при этом живые строки всегда перепроверяются
 *   в БД с актуальным `baseFilter` и `confidential = false`.
 */
export class SearchSemanticCache {
  private readonly embedCache = new Map<string, { vector: number[]; expiresAt: number }>();
  private readonly rankedCache = new Map<
    string,
    RankedSemanticCacheEntry & { expiresAt: number }
  >();

  /** Полностью очищает кэши эмбеддингов и отранжированных ключей (используется в тестах). */
  clear(): void {
    this.embedCache.clear();
    this.rankedCache.clear();
  }

  /** Возвращает закэшированный вектор запроса или `null`, если записи нет / TTL истёк. */
  getEmbedding(model: string, query: string): number[] | null {
    const key = `${model}:${query.trim().toLowerCase()}`;
    const hit = this.embedCache.get(key);
    if (!hit) return null;
    if (hit.expiresAt <= Date.now()) {
      this.embedCache.delete(key);
      return null;
    }
    return hit.vector;
  }

  /** Сохраняет вектор запроса в LRU-кэше с ограниченной ёмкостью. */
  setEmbedding(model: string, query: string, vector: number[]): void {
    const key = `${model}:${query.trim().toLowerCase()}`;
    if (this.embedCache.size >= EMBED_CACHE_MAX) {
      const oldest = this.embedCache.keys().next().value;
      if (oldest !== undefined) this.embedCache.delete(oldest);
    }
    this.embedCache.set(key, { vector, expiresAt: Date.now() + EMBED_CACHE_TTL_MS });
  }

  /** Возвращает кэш отранжированных ключей для пагинации по курсору или `null`. */
  getRanked(model: string, params: SearchSqlParams): RankedSemanticCacheEntry | null {
    const key = this.rankedKey(model, params);
    const hit = this.rankedCache.get(key);
    if (!hit) return null;
    if (hit.expiresAt <= Date.now()) {
      this.rankedCache.delete(key);
      return null;
    }
    return hit;
  }

  /** Сохраняет отранжированные ключи для последующих страниц пагинации. */
  setRanked(model: string, params: SearchSqlParams, entry: RankedSemanticCacheEntry): void {
    const key = this.rankedKey(model, params);
    if (this.rankedCache.size >= RANKED_CACHE_MAX) {
      const oldest = this.rankedCache.keys().next().value;
      if (oldest !== undefined) this.rankedCache.delete(oldest);
    }
    this.rankedCache.set(key, { ...entry, expiresAt: Date.now() + RANKED_CACHE_TTL_MS });
  }

  /** Ключ кэша выдачи: `actorId`, модель, фильтры, `enabledTypes` и pre-filter видимости. */
  private rankedKey(model: string, params: SearchSqlParams): string {
    return JSON.stringify([
      model,
      params.actorId,
      params.q,
      params.sort,
      params.enabledTypes,
      params.types,
      params.projectId ?? null,
      params.boostProjectId ?? null,
      params.conversationId ?? null,
      params.restrictToKbSpaces ?? false,
      params.excludeConfidential ?? false,
      params.secretProjectIds ?? [],
      params.from?.toISOString() ?? null,
      params.toExclusive?.toISOString() ?? null,
      params.counterpartyIds,
      params.visibility.sql,
      params.visibility.values,
    ]);
  }
}

/** Лимитер параллельных семантических GPU-запросов (общий и на одного сотрудника). */
export class SemanticSlotLimiter {
  private activeTotal = 0;
  private readonly activeByUser = new Map<string, number>();

  constructor(
    private readonly maxTotal: number,
    private readonly maxPerUser: number,
  ) {}

  get total(): number {
    return this.activeTotal;
  }

  tryAcquire(actorId: string): boolean {
    const userActive = this.activeByUser.get(actorId) ?? 0;
    if (this.activeTotal >= this.maxTotal || userActive >= this.maxPerUser) return false;
    this.activeTotal += 1;
    this.activeByUser.set(actorId, userActive + 1);
    return true;
  }

  release(actorId: string): void {
    this.activeTotal = Math.max(0, this.activeTotal - 1);
    const prev = this.activeByUser.get(actorId) ?? 0;
    if (prev <= 1) this.activeByUser.delete(actorId);
    else this.activeByUser.set(actorId, prev - 1);
  }
}
