/**
 * Read-порт семантического поиска по чанкам Базы знаний (#1251, разблокировка #1209).
 *
 * Использует единую таблицу `search_chunks` (`pgvector`, partial HNSW `halfvec(1024)` +
 * `hnsw.iterative_scan = relaxed_order` + `ef_search = 100`) с обязательным
 * pre-filter по `readableSpaceIds` (I8) и `doc.confidential = false` (ADR-0050).
 */

export const KB_SEMANTIC_CHUNK_READER = Symbol('KB_SEMANTIC_CHUNK_READER');

/** Один релевантный фрагмент статьи БЗ, найденный по косинусному сходству векторов. */
export interface KbSemanticChunkHit {
  pageId: string;
  spaceId: string;
  title: string;
  headingSlug: string | null;
  headingPath: string | null;
  contextPrefix: string;
  content: string;
  /** Косинусное сходство в диапазоне `[0, 1]` (`1 - cosine_distance`). */
  similarity: number;
}

/** Параметры семантического поиска чанков БЗ. */
export interface KbSemanticSearchInput {
  query: string;
  /** Предварительно отфильтрованный список доступных пользователю пространств БЗ (pre-filter). */
  readableSpaceIds: readonly string[];
  /** Макс. число возвращаемых чанков (1..50, по умолчанию 15). */
  limit?: number;
  signal?: AbortSignal;
}

/** Read-порт семантического поиска чанков БЗ поверх единой `search_chunks`. */
export interface KbSemanticChunkReader {
  /** Возвращает true, если семантический контур включён (`SEARCH_SEMANTIC_ENABLED=true`). */
  isAvailable(): boolean;
  /** Выполняет векторный HNSW-поиск чанков БЗ в пределах `readableSpaceIds`. */
  searchKbChunks(input: KbSemanticSearchInput): Promise<KbSemanticChunkHit[]>;
}
