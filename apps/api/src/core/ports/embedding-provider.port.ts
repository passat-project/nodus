import type { AiSearchInteractivePriority } from './ai-search-priority-gate.port.js';

/**
 * Сменный порт провайдера текстовых эмбеддингов (#1251, ADR-0062, I11/I13).
 *
 * По умолчанию используется локальный `HttpOpenAiEmbeddingProvider`
 * (`Qwen3-Embedding-4B Q4_K_M` в `llama-server --embedding --pooling last`,
 * Matryoshka 1024d, внутренняя сеть `nodus_internal`). При `SEARCH_SEMANTIC_ENABLED=false`
 * подключается `NoopEmbeddingProvider` — портал работает без GPU.
 */

export const EMBEDDING_PROVIDER = Symbol('EMBEDDING_PROVIDER');

/** Опции вычисления вектора запроса в `embedQuery` (#1386). */
export interface EmbedQueryOptions {
  /** Переопределение `Instruct: ...\nQuery: ` для специализированного поиска (например, каталога инструментов). */
  instruction?: string;
  /** Приоритет доступа к GPU (`'user'` по умолчанию, `'assistant'` для вызовов ИИ-ассистента). */
  priority?: AiSearchInteractivePriority;
}

/** Порт генерации L2-нормализованных векторов фиксированной размерности (по умолчанию 1024d). */
export interface EmbeddingProvider {
  /** Возвращает true, если семантический контур включён и провайдер готов к вызовам. */
  isAvailable(): boolean;

  /** Идентификатор активной модели (пишется в `search_chunks.embedding_model`). */
  modelName(): string;

  /** Целевая размерность выходных векторов (соответствует `search_chunks.embedding halfvec(N)`). */
  dimensions(): number;

  /**
   * Вычисляет эмбеддинги для массива документов/чанков (БЕЗ `Instruct:` префикса).
   * Порядок выходных векторов строго соответствует порядку `texts`.
   */
  embedDocuments(texts: readonly string[], signal?: AbortSignal): Promise<number[][]>;

  /**
   * Вычисляет эмбеддинг для поискового запроса (с применением `Instruct:` префикса
   * `EMBEDDING_QUERY_INSTRUCTION` или переопределения `options.instruction` для Qwen3-Embedding).
   */
  embedQuery(query: string, signal?: AbortSignal, options?: EmbedQueryOptions): Promise<number[]>;
}
