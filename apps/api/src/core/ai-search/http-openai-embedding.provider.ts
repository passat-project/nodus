import { Logger } from '@nestjs/common';

import type { AiSearchPriorityGatePort } from '../ports/ai-search-priority-gate.port.js';
import type { EmbedQueryOptions, EmbeddingProvider } from '../ports/embedding-provider.port.js';
import { readErrorBodySnippet } from '../redis/bullmq-helpers.js';
import {
  readBoundedResponseText,
  safeUtf16Slice,
  truncateAndNormalizeVector,
} from './vector-math.js';

/** Потолок размера HTTP-ответа `/v1/embeddings` (16 МБ — защита от OOM при батче). */
const MAX_EMBEDDING_RESPONSE_BYTES = 16 * 1024 * 1024;
/**
 * Символьный бюджет одного HTTP-батча `/v1/embeddings` под `--ubatch-size 2048` (#1269):
 * на цифровых сметах и OCR-таблицах 1 символ ≈ 1.0–1.5 токена, поэтому батч > 1 200 знаков
 * разбивается по 1 документу, предотвращая HTTP 500 `input is too large to process`.
 */
const MAX_EMBEDDING_BATCH_CHARS = 1_200;
/** Ступени безопасного усечения сверхплотного одиночного чанка при явном переполнении `ubatch-size` / `ctx-size`. */
const SINGLE_INPUT_SHRINK_RATIOS = [0.7, 0.45, 0.25] as const;
/** Жёсткий верхний потолок финальной ступени усечения, гарантированно помещающийся в `--ubatch-size 2048`. */
const FINAL_SHRINK_HARD_CAP_CHARS = 400;
/** Минимальная длина текста, при которой допускается усечение на переполнении `ubatch-size`. */
const MIN_SHRINKABLE_TEXT_CHARS = 200;
/** Максимальная длина поискового запроса в `embedQuery` (защита `--ctx-size 2048` для прямых RAG-вызовов). */
const MAX_EMBED_QUERY_CHARS = 1_000;
/** Маркеры транзиентных/системных ошибок, которые НЕЛЬЗЯ классифицировать как переполнение `ubatch-size` (#1269). */
const BATCH_OVERFLOW_DENY_RE =
  /out of memory|\boom\b|cuda|vulkan|alloc|timeout|unauthorized|invalid.*token/i;
/** Явные фразы `llama-server` / OpenAI API о переполнении батча или контекстного окна. */
const BATCH_OVERFLOW_MESSAGE_RE =
  /too large|ubatch|n_ubatch|n_batch|batch size|context length|context size|max_tokens|token limit|exceeds.*(context|limit|length|size)|input.*too.*(long|large)/i;

/** Внутренняя ошибка с HTTP-статусом для отличия переполнения батча (400/500) от сетевых сбоев. */
class EmbeddingHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'EmbeddingHttpError';
  }
}

/** Группирует входные тексты в микро-батчи с учётом и `batchSize`, и символьного бюджета `maxChars`. */
function packEmbeddingBatches(
  texts: readonly string[],
  maxBatchSize: number,
  maxBatchChars: number,
): string[][] {
  const batches: string[][] = [];
  let current: string[] = [];
  let currentChars = 0;

  for (const text of texts) {
    const fitsCount = current.length < maxBatchSize;
    const fitsChars = current.length === 0 || currentChars + text.length <= maxBatchChars;
    if (current.length > 0 && (!fitsCount || !fitsChars)) {
      batches.push(current);
      current = [text];
      currentChars = text.length;
    } else {
      current.push(text);
      currentChars += text.length;
    }
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

/**
 * Проверяет, вызвана ли HTTP-ошибка (400/500) именно переполнением `ubatch-size` / `ctx-size` в `llama-server`.
 * Транзиентные HTTP 500 (CUDA OOM, рестарт) НЕ перехватываются, чтобы не сохранять усечённый вектор под полным SHA-256 (#1269).
 */
function isRecoverableBatchSizeError(error: unknown): boolean {
  if (!(error instanceof EmbeddingHttpError)) return false;
  if (error.status !== 400 && error.status !== 500) return false;
  return (
    !BATCH_OVERFLOW_DENY_RE.test(error.message) && BATCH_OVERFLOW_MESSAGE_RE.test(error.message)
  );
}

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

/** Нормализует `Instruct:` префикс Qwen3-Embedding (разворачивает `\\n` и гарантирует хвостовой пробел). */
function normalizeInstruction(raw: string): string {
  const unescaped = raw.replace(/\\n/g, '\n');
  return unescaped.length > 0 && !/\s$/.test(unescaped) ? `${unescaped} ` : unescaped;
}

/**
 * HTTP-адаптер `EmbeddingProvider` для OpenAI-совместимого `/v1/embeddings` (`llama-server`, #1251, #1269):
 * - документы (`embedDocuments`) уходят без префикса с динамической упаковкой под `--ubatch-size 2048`
 *   и автоматическим fallback `batch 2 → 1` / усечением сверхплотных смет и OCR-таблиц;
 * - запросы (`embedQuery`) получают `Instruct:` префикс с гарантированным хвостовым пробелом;
 * - каждый вектор обрезается до `dimensions` (Matryoshka `1024d`) и L2-нормализуется.
 */
export class HttpOpenAiEmbeddingProvider implements EmbeddingProvider {
  private readonly logger = new Logger(HttpOpenAiEmbeddingProvider.name);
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
    // В .env переносы строк экранируют как `\\n`, а редакторы часто срезают хвостовой пробел после `Query:` (#1269).
    this.normalizedInstruction = normalizeInstruction(config.queryInstruction);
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
    const batches = packEmbeddingBatches(texts, batchSize, MAX_EMBEDDING_BATCH_CHARS);
    const result: number[][] = [];
    for (const batch of batches) {
      const vectors = await this.requestBatchAdaptive(batch, signal);
      result.push(...vectors);
    }
    return result;
  }

  async embedQuery(
    query: string,
    signal?: AbortSignal,
    options?: EmbedQueryOptions,
  ): Promise<number[]> {
    const instruction =
      options?.instruction !== undefined
        ? normalizeInstruction(options.instruction)
        : this.normalizedInstruction;
    const maxQueryChars = Math.max(64, MAX_EMBED_QUERY_CHARS - instruction.length);
    const safeQuery =
      query.length > maxQueryChars ? safeUtf16Slice(query, maxQueryChars).trim() : query;
    const prefixed = `${instruction}${safeQuery}`;
    const execute = (): Promise<number[][]> => this.requestBatch([prefixed], signal);
    const vectors = this.priorityGate
      ? await this.priorityGate.runInteractive(execute, {
          priority: options?.priority ?? 'user',
          signal,
        })
      : await execute();
    const first = vectors[0];
    if (!first) {
      throw new Error('Embedding provider returned empty vector list for query');
    }
    return first;
  }

  /**
   * Выполняет фоновый батч с уступкой GPU интерактивному поиску и самовосстановлением:
   * - при HTTP 400/500 на батче `> 1` дробит его пополам до одиночных запросов;
   * - при HTTP 400/500 на одиночном сверхплотном чанке (сметы/таблицы) безопасно усекает его.
   */
  private async requestBatchAdaptive(
    slice: readonly string[],
    signal?: AbortSignal,
  ): Promise<number[][]> {
    await this.priorityGate?.waitForBackgroundTurn(signal);
    try {
      return await this.requestBatch(slice, signal);
    } catch (error) {
      if (signal?.aborted || !isRecoverableBatchSizeError(error)) throw error;

      if (slice.length > 1) {
        const mid = Math.ceil(slice.length / 2);
        const left = await this.requestBatchAdaptive(slice.slice(0, mid), signal);
        const right = await this.requestBatchAdaptive(slice.slice(mid), signal);
        return [...left, ...right];
      }

      const single = slice[0]!;
      if (single.length < MIN_SHRINKABLE_TEXT_CHARS) throw error;
      let lastError: unknown = error;
      let prevAttemptLen = single.length;
      for (let stepIdx = 0; stepIdx < SINGLE_INPUT_SHRINK_RATIOS.length; stepIdx++) {
        const ratio = SINGLE_INPUT_SHRINK_RATIOS[stepIdx]!;
        const rawCap = Math.max(100, Math.floor(single.length * ratio));
        const targetLen =
          stepIdx === SINGLE_INPUT_SHRINK_RATIOS.length - 1
            ? Math.min(rawCap, FINAL_SHRINK_HARD_CAP_CHARS)
            : rawCap;
        const shortened = safeUtf16Slice(single, targetLen).trim();
        if (!shortened || shortened.length >= prevAttemptLen) continue;
        prevAttemptLen = shortened.length;
        await this.priorityGate?.waitForBackgroundTurn(signal);
        try {
          const vectors = await this.requestBatch([shortened], signal);
          this.logger.warn(
            `Сверхплотный чанк усечён (${single.length} → ${shortened.length} знаков, ratio=${ratio}) из-за ubatch-size`,
          );
          return vectors;
        } catch (retryError) {
          if (signal?.aborted || !isRecoverableBatchSizeError(retryError)) throw retryError;
          lastError = retryError;
        }
      }
      throw lastError;
    }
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
      throw new EmbeddingHttpError(
        response.status,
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
