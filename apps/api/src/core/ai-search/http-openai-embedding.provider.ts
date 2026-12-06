import type { AiSearchPriorityGatePort } from '../ports/ai-search-priority-gate.port.js';
import type { EmbeddingProvider } from '../ports/embedding-provider.port.js';
import { readErrorBodySnippet } from '../redis/bullmq-helpers.js';
import { readBoundedResponseText, truncateAndNormalizeVector } from './vector-math.js';

/** Потолок размера HTTP-ответа `/v1/embeddings` (16 МБ — защита от OOM при батче). */
const MAX_EMBEDDING_RESPONSE_BYTES = 16 * 1024 * 1024;

/** Конфигурация локального OpenAI-совместимого провайдера эмбеддингов (`llama-server`). */
export interface HttpOpenAiEmbeddingConfig {
  /** Базовый URL сервиса (`http://nodus-embed:8081`). */
  baseUrl: string;
  /** Опциональный Bearer-ключ (пусто — без заголовка авторизации в `nodus_internal`). */
  apiKey?: string;
  /** Имя модели (`Qwen3-Embedding-4B-Q4_K_M`). */
  model: string;
  /** Целевая размерность Matryoshka (`1024`). */
  dimensions: number;
  /** Префикс `Instruct: ...\nQuery: `, применяемый ТОЛЬКО к запросам (`embedQuery`). */
  queryInstruction: string;
  /** Таймаут одного батч-запроса (мс). */
  timeoutMs: number;
  /** Макс. число текстов в одном HTTP-запросе. */
  batchSize: number;
}

/**
 * HTTP-адаптер `EmbeddingProvider` для OpenAI-совместимого `/v1/embeddings` (`llama-server`, #1251):
 * - документы (`embedDocuments`) уходят без префикса;
 * - запросы (`embedQuery`) получают `Instruct:` префикс;
 * - каждый вектор обрезается до `dimensions` (Matryoshka `1024d`) и L2-нормализуется.
 */
export class HttpOpenAiEmbeddingProvider implements EmbeddingProvider {
  private readonly endpointUrl: string;
  private readonly normalizedInstruction: string;

  constructor(
    private readonly config: HttpOpenAiEmbeddingConfig,
    private readonly fetchFn: typeof fetch = fetch,
    private readonly priorityGate?: AiSearchPriorityGatePort,
  ) {
    const trimmed = config.baseUrl.replace(/\/+$/, '');
    this.endpointUrl = trimmed.endsWith('/v1')
      ? `${trimmed}/embeddings`
      : `${trimmed}/v1/embeddings`;
    // В .env переносы строк часто экранируют как `\\n` — приводим к настоящему `\n`.
    this.normalizedInstruction = config.queryInstruction.replace(/\\n/g, '\n');
  }

  isAvailable(): boolean {
    return true;
  }

  modelName(): string {
    return this.config.model;
  }

  dimensions(): number {
    return this.config.dimensions;
  }

  async embedDocuments(texts: readonly string[], signal?: AbortSignal): Promise<number[][]> {
    if (texts.length === 0) return [];
    const batchSize = Math.max(1, this.config.batchSize);
    const result: number[][] = [];
    for (let offset = 0; offset < texts.length; offset += batchSize) {
      // Перед каждым микро-батчем уступаем GPU живому интерактивному Умному поиску (#1262).
      await this.priorityGate?.waitForBackgroundTurn(signal);
      const slice = texts.slice(offset, offset + batchSize);
      const vectors = await this.requestBatch(slice, signal);
      result.push(...vectors);
    }
    return result;
  }

  async embedQuery(query: string, signal?: AbortSignal): Promise<number[]> {
    const prefixed = `${this.normalizedInstruction}${query}`;
    const execute = (): Promise<number[][]> => this.requestBatch([prefixed], signal);
    const vectors = this.priorityGate
      ? await this.priorityGate.runInteractive(execute)
      : await execute();
    const first = vectors[0];
    if (!first) {
      throw new Error('Embedding provider returned empty vector list for query');
    }
    return first;
  }

  /** Выполняет один HTTP-запрос `/v1/embeddings` для батча и нормализует векторы. */
  private async requestBatch(
    inputs: readonly string[],
    externalSignal?: AbortSignal,
  ): Promise<number[][]> {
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
        input: inputs,
        encoding_format: 'float',
      }),
      redirect: 'error',
      signal: combinedSignal,
    });

    if (!response.ok) {
      const detail = await readErrorBodySnippet(response);
      throw new Error(
        `Embedding server responded with HTTP ${response.status}${detail ? `: ${detail}` : ''}`,
      );
    }

    const rawText = await readBoundedResponseText(
      response,
      MAX_EMBEDDING_RESPONSE_BYTES,
      'Embedding',
    );
    return this.parseResponse(rawText, inputs.length);
  }

  /** Парсит OpenAI-формат `{ data: [{ index, embedding }] }` с проверкой индексов и Matryoshka+L2. */
  private parseResponse(rawText: string, expectedCount: number): number[][] {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      throw new Error('Embedding server returned invalid JSON');
    }
    const data = (parsed as { data?: unknown })?.data;
    if (!Array.isArray(data) || data.length !== expectedCount) {
      throw new Error(
        `Embedding server returned ${Array.isArray(data) ? data.length : 'invalid'} vectors, expected ${expectedCount}`,
      );
    }

    const ordered = new Array<number[] | undefined>(expectedCount).fill(undefined);
    for (let fallbackIdx = 0; fallbackIdx < data.length; fallbackIdx++) {
      const item = data[fallbackIdx] as { index?: unknown; embedding?: unknown } | null;
      const idx =
        typeof item?.index === 'number' && Number.isInteger(item.index) ? item.index : fallbackIdx;
      if (idx < 0 || idx >= expectedCount || ordered[idx] !== undefined) {
        throw new Error(`Embedding server returned duplicate or out-of-range index ${idx}`);
      }
      if (!Array.isArray(item?.embedding)) {
        throw new Error(`Embedding item at index ${idx} has no numeric array`);
      }
      ordered[idx] = truncateAndNormalizeVector(item.embedding as number[], this.config.dimensions);
    }

    const out = new Array<number[]>(expectedCount);
    for (let i = 0; i < expectedCount; i++) {
      const vec = ordered[i];
      if (!vec) throw new Error(`Missing embedding vector at index ${i}`);
      out[i] = vec;
    }
    return out;
  }
}
