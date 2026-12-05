/**
 * Сменный порт encoder-only кросс-энкодера реранкера (#1251, ADR-0062, I11/I13).
 *
 * По умолчанию используется локальный `HttpLlamaRerankerProvider`
 * (`BAAI/bge-reranker-v2-m3 Q8_0`, Apache 2.0, `llama-server --reranking --pooling rank`).
 * Возвращает откалиброванные оценки релевантности в диапазоне `[0.00, 1.00]`.
 */

export const RERANKER_PROVIDER = Symbol('RERANKER_PROVIDER');

/** Порт кросс-энкодерного переранжирования кандидатов поиска. */
export interface RerankerProvider {
  /** Возвращает true, если реранкер включён и настроен. */
  isAvailable(): boolean;

  /** Имя модели кросс-энкодера (для телеметрии и логов). */
  modelName(): string;

  /**
   * Оценивает релевантность каждого текста из `documents` к запросу `query`.
   * Возвращает массив чисел в диапазоне `[0, 1]` ровно той же длины и в том же
   * порядке, что `documents` (сырые логиты бэкенда калибруются через `sigmoid`).
   */
  rerank(query: string, documents: readonly string[], signal?: AbortSignal): Promise<number[]>;
}
