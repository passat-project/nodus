import type { RerankerProvider } from '../ports/reranker-provider.port.js';
import { readErrorBodySnippet } from '../redis/bullmq-helpers.js';
import { normalizeRerankScore, readBoundedResponseText } from './vector-math.js';

/** Потолок размера HTTP-ответа `/v1/rerank` (2 МБ — на 25–100 кандидатов это ~4 КБ). */
const MAX_RERANKER_RESPONSE_BYTES = 2 * 1024 * 1024;

/** Конфигурация локального кросс-энкодера `llama-server --reranking --pooling rank`. */
export interface HttpLlamaRerankerConfig {
  /** Базовый URL сервиса (`http://nodus-rerank:8082`). */
  baseUrl: string;
  /** Опциональный Bearer-ключ. */
  apiKey?: string;
  /** Имя модели (`bge-reranker-v2-m3-Q8_0`). */
  model: string;
  /** Таймаут HTTP-вызова (мс; дефолт 6000 мс, #1262). */
  timeoutMs: number;
  /** Формат сырой оценки бэкенда (`logit` по умолчанию для `llama-server` → `sigmoid`). */
  rawScoreMode?: 'logit' | 'probability';
}

/**
 * HTTP-адаптер `RerankerProvider` для `llama-server /v1/rerank` (`BAAI/bge-reranker-v2-m3`, #1251):
 * - отправляет `{ model, query, documents, top_n }`;
 * - восстанавливает исходный порядок `documents` по `result.index`;
 * - калибрует сырые логиты через `sigmoid` в `[0.00, 1.00]`.
 */
export class HttpLlamaRerankerProvider implements RerankerProvider {
  private readonly endpointUrl: string;
  private readonly rawScoreMode: 'logit' | 'probability';

  constructor(
    private readonly config: HttpLlamaRerankerConfig,
    private readonly fetchFn: typeof fetch = fetch,
  ) {
    const trimmed = config.baseUrl.replace(/\/+$/, '');
    this.endpointUrl = trimmed.endsWith('/v1') ? `${trimmed}/rerank` : `${trimmed}/v1/rerank`;
    this.rawScoreMode = config.rawScoreMode ?? 'logit';
  }

  isAvailable(): boolean {
    return true;
  }

  modelName(): string {
    return this.config.model;
  }

  async rerank(
    query: string,
    documents: readonly string[],
    externalSignal?: AbortSignal,
  ): Promise<number[]> {
    if (documents.length === 0) return [];

    const timeoutSignal = AbortSignal.timeout(this.config.timeoutMs);
    const combinedSignal = externalSignal
      ? AbortSignal.any([externalSignal, timeoutSignal])
      : timeoutSignal;

    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json',
    };
    if (this.config.apiKey) {
      headers.authorization = `Bearer ${this.config.apiKey}`;
    }

    const response = await this.fetchFn(this.endpointUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: this.config.model,
        query,
        documents,
        top_n: documents.length,
      }),
      redirect: 'error',
      signal: combinedSignal,
    });

    if (!response.ok) {
      const detail = await readErrorBodySnippet(response);
      throw new Error(
        `Reranker server responded with HTTP ${response.status}${detail ? `: ${detail}` : ''}`,
      );
    }

    const rawText = await readBoundedResponseText(
      response,
      MAX_RERANKER_RESPONSE_BYTES,
      'Reranker',
    );
    return this.parseResponse(rawText, documents.length);
  }

  /** Парсит `{ results: [{ index, relevance_score }] }` в массив `[0..1]` исходного порядка. */
  private parseResponse(rawText: string, expectedCount: number): number[] {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      throw new Error('Reranker server returned invalid JSON');
    }
    const results = (parsed as { results?: unknown })?.results;
    if (!Array.isArray(results)) {
      throw new Error('Reranker server response is missing results array');
    }

    const scores = new Array<number | undefined>(expectedCount).fill(undefined);
    for (const entry of results) {
      const item = entry as { index?: unknown; relevance_score?: unknown } | null;
      if (
        typeof item?.index !== 'number' ||
        !Number.isInteger(item.index) ||
        item.index < 0 ||
        item.index >= expectedCount ||
        scores[item.index] !== undefined
      ) {
        throw new Error(
          `Reranker returned invalid or duplicate document index (${typeof item?.index})`,
        );
      }
      if (typeof item.relevance_score !== 'number' || !Number.isFinite(item.relevance_score)) {
        throw new Error(`Reranker returned non-numeric score at index ${item.index}`);
      }
      scores[item.index] = normalizeRerankScore(item.relevance_score, this.rawScoreMode);
    }

    const out = new Array<number>(expectedCount);
    for (let i = 0; i < expectedCount; i++) {
      const score = scores[i];
      if (score === undefined) {
        throw new Error(`Reranker omitted score for document index ${i}`);
      }
      out[i] = score;
    }
    return out;
  }
}
