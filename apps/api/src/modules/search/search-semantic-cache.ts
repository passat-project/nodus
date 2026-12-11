import type { SearchSqlParams } from './search-query.sql.js';
import type { SearchResultRow } from './search.repository.js';

/** TTL и потолок LRU-кэша эмбеддингов запроса (#1431): повторный запрос не ждёт GPU. */
const EMBED_CACHE_TTL_MS = 10 * 60_000;
const EMBED_CACHE_MAX = 500;
/** TTL и потолок кэша отранжированной выдачи под курсор пагинации («Показать ещё», #1431). */
const RANKED_CACHE_TTL_MS = 2 * 60_000;
const RANKED_CACHE_MAX = 200;

/** Запись кэша отранжированной семантической выдачи для пагинации по курсору. */
export interface RankedSemanticCacheEntry {
  items: SearchResultRow[];
  facetCounts: Record<string, number>;
}

/**
 * In-memory LRU-кэш гибридного поиска (#1431):
 * - эмбеддинги запросов (10 мин, до 500 шт.) экономят GPU на повторных и одинаковых запросах;
 * - отранжированная выдача под курсор пагинации (2 мин, до 200 шт.) избавляет от повторного
 *   прогона кросс-энкодера при нажатии «Показать ещё». Ключ включает `actorId`, `enabledTypes`,
 *   все фильтры и сериализованный pre-filter видимости (`visibility.sql` + `visibility.values`),
 *   что исключает утечку чужих документов при изменении прав.
 */
export class SearchSemanticCache {
  private readonly embedCache = new Map<string, { vector: number[]; expiresAt: number }>();
  private readonly rankedCache = new Map<
    string,
    RankedSemanticCacheEntry & { expiresAt: number }
  >();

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

  /** Возвращает кэш отранжированной выдачи для пагинации по курсору или `null`. */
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

  /** Сохраняет отранжированную выдачу для последующих страниц пагинации. */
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
