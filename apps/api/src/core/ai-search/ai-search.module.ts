import { Global, Logger, Module } from '@nestjs/common';

import {
  AI_SEARCH_PRIORITY_GATE,
  AI_SEARCH_TIMEOUTS,
  type AiSearchPriorityGatePort,
  type AiSearchTimeouts,
} from '../ports/ai-search-priority-gate.port.js';
import { EMBEDDING_PROVIDER, type EmbeddingProvider } from '../ports/embedding-provider.port.js';
import { RERANKER_PROVIDER, type RerankerProvider } from '../ports/reranker-provider.port.js';
import { AiSearchPriorityGate } from './ai-search-priority.gate.js';
import { HttpLlamaRerankerProvider } from './http-llama-reranker.provider.js';
import { HttpOpenAiEmbeddingProvider } from './http-openai-embedding.provider.js';
import { NoopEmbeddingProvider } from './noop-embedding.provider.js';
import { NoopRerankerProvider } from './noop-reranker.provider.js';

const DEFAULT_EMBEDDING_URL = 'http://nodus-embed:8081';
/** Имя модели эмбеддингов по умолчанию (единый источник правды для модуля и CLI, #1264). */
export const DEFAULT_EMBEDDING_MODEL = 'Qwen3-Embedding-4B-Q4_K_M';
const DEFAULT_EMBEDDING_DIM = 1024;
const DEFAULT_EMBEDDING_INSTRUCTION =
  'Instruct: Given a corporate portal search query in Russian or English, retrieve relevant documents, tasks, correspondence, knowledge base articles and messages\nQuery: ';
/** Таймаут фонового батча эмбеддингов (мс): запас под длинные чанки на одной GPU (#1262). */
const DEFAULT_EMBEDDING_TIMEOUT_MS = 45_000;
/** Размер микро-батча фоновой векторизации (1–2 чанка освобождают слот GPU каждые ~1–2 с, #1262). */
const DEFAULT_EMBEDDING_BATCH_SIZE = 2;
/** Интерактивный таймаут эмбеддинга запроса в горячем пути `Ctrl+K` (мс, #1262). */
const DEFAULT_SEMANTIC_EMBED_TIMEOUT_MS = 5_000;

const DEFAULT_RERANKER_URL = 'http://nodus-rerank:8082';
const DEFAULT_RERANKER_MODEL = 'bge-reranker-v2-m3-Q8_0';
/** Таймаут кросс-энкодера реранкера в горячем пути `Ctrl+K` (мс, #1262). */
const DEFAULT_RERANKER_TIMEOUT_MS = 6_000;

/** Разбирает булевый env-флаг с поддержкой 1/true/yes/on. */
function parseBoolEnv(raw: string | undefined): boolean {
  if (!raw) return false;
  return ['1', 'true', 'yes', 'on'].includes(raw.trim().toLowerCase());
}

/** Разбирает целое число из env в пределах [min, max]. */
function parseIntEnv(raw: string | undefined, fallback: number, min: number, max: number): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  const int = Math.trunc(num);
  return int >= min && int <= max ? int : fallback;
}

/** Проверяет, что URL использует безопасную схему http:// или https:// (защита от file://, ftp:// и т.п.). */
function assertHttpUrl(rawUrl: string, envName: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`${envName}: некорректный URL`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${envName}: допустимы только схемы http:// или https://`);
  }
  return rawUrl;
}

/** Извлекает только `origin` (scheme + host + port) для безопасного стартового лога без секретов. */
function safeOrigin(rawUrl: string): string {
  try {
    return new URL(rawUrl).origin;
  } catch {
    return '<invalid-url>';
  }
}

/** Фабрика `EMBEDDING_PROVIDER`: при `SEARCH_SEMANTIC_ENABLED=false` возвращает `NoopEmbeddingProvider`. */
export function createEmbeddingProvider(
  env: NodeJS.ProcessEnv = process.env,
  logger: Pick<Logger, 'log'> = new Logger('AiSearchModule'),
  priorityGate?: AiSearchPriorityGatePort,
): EmbeddingProvider {
  const model = env.EMBEDDING_MODEL?.trim() || DEFAULT_EMBEDDING_MODEL;
  const dimensions = parseIntEnv(env.EMBEDDING_DIM, DEFAULT_EMBEDDING_DIM, 64, 4096);
  if (!parseBoolEnv(env.SEARCH_SEMANTIC_ENABLED)) {
    return new NoopEmbeddingProvider(model, dimensions);
  }
  const baseUrl = assertHttpUrl(
    env.EMBEDDING_BASE_URL?.trim() || DEFAULT_EMBEDDING_URL,
    'EMBEDDING_BASE_URL',
  );
  const apiKey = env.EMBEDDING_API_KEY?.trim() || undefined;
  const queryInstruction =
    env.EMBEDDING_QUERY_INSTRUCTION?.trim() !== '' && env.EMBEDDING_QUERY_INSTRUCTION !== undefined
      ? env.EMBEDDING_QUERY_INSTRUCTION
      : DEFAULT_EMBEDDING_INSTRUCTION;
  const timeoutMs = parseIntEnv(
    env.EMBEDDING_TIMEOUT_MS,
    DEFAULT_EMBEDDING_TIMEOUT_MS,
    1_000,
    120_000,
  );
  const batchSize = parseIntEnv(env.EMBEDDING_BATCH_SIZE, DEFAULT_EMBEDDING_BATCH_SIZE, 1, 128);
  logger.log(
    `Локальные эмбеддинги включены: ${safeOrigin(baseUrl)} (model=${model}, dim=${dimensions}, batch=${batchSize})`,
  );
  return new HttpOpenAiEmbeddingProvider(
    {
      baseUrl,
      apiKey,
      model,
      dimensions,
      queryInstruction,
      timeoutMs,
      batchSize,
    },
    fetch,
    priorityGate,
  );
}

/** Фабрика интерактивных таймаутов конвейера Умного поиска (`Ctrl+K`, #1262). */
export function createAiSearchTimeouts(env: NodeJS.ProcessEnv = process.env): AiSearchTimeouts {
  return {
    embedQueryTimeoutMs: parseIntEnv(
      env.SEARCH_SEMANTIC_EMBED_TIMEOUT_MS,
      DEFAULT_SEMANTIC_EMBED_TIMEOUT_MS,
      500,
      30_000,
    ),
    rerankTimeoutMs: parseIntEnv(env.RERANKER_TIMEOUT_MS, DEFAULT_RERANKER_TIMEOUT_MS, 500, 30_000),
  };
}

/** Фабрика `RERANKER_PROVIDER`: при `SEARCH_SEMANTIC_ENABLED=false` возвращает `NoopRerankerProvider`. */
export function createRerankerProvider(
  env: NodeJS.ProcessEnv = process.env,
  logger: Pick<Logger, 'log'> = new Logger('AiSearchModule'),
): RerankerProvider {
  const model = env.RERANKER_MODEL?.trim() || DEFAULT_RERANKER_MODEL;
  if (!parseBoolEnv(env.SEARCH_SEMANTIC_ENABLED)) {
    return new NoopRerankerProvider(model);
  }
  const baseUrl = assertHttpUrl(
    env.RERANKER_BASE_URL?.trim() || DEFAULT_RERANKER_URL,
    'RERANKER_BASE_URL',
  );
  const apiKey = env.RERANKER_API_KEY?.trim() || undefined;
  const timeoutMs = parseIntEnv(env.RERANKER_TIMEOUT_MS, DEFAULT_RERANKER_TIMEOUT_MS, 500, 30_000);
  logger.log(
    `Локальный реранкер включён: ${safeOrigin(baseUrl)} (model=${model}, timeout=${timeoutMs}ms)`,
  );
  return new HttpLlamaRerankerProvider({
    baseUrl,
    apiKey,
    model,
    timeoutMs,
  });
}

/**
 * Глобальный core-модуль провайдеров семантического поиска (#1251, #1262, ADR-0062, I11/I13):
 * экспортирует `EMBEDDING_PROVIDER`, `RERANKER_PROVIDER`, координатор приоритета GPU
 * (`AI_SEARCH_PRIORITY_GATE`) и настраиваемые таймауты (`AI_SEARCH_TIMEOUTS`).
 */
@Global()
@Module({
  providers: [
    { provide: AI_SEARCH_PRIORITY_GATE, useFactory: () => new AiSearchPriorityGate() },
    { provide: AI_SEARCH_TIMEOUTS, useFactory: () => createAiSearchTimeouts() },
    {
      provide: EMBEDDING_PROVIDER,
      inject: [AI_SEARCH_PRIORITY_GATE],
      useFactory: (priorityGate: AiSearchPriorityGatePort) =>
        createEmbeddingProvider(process.env, new Logger('AiSearchModule'), priorityGate),
    },
    { provide: RERANKER_PROVIDER, useFactory: () => createRerankerProvider() },
  ],
  exports: [AI_SEARCH_PRIORITY_GATE, AI_SEARCH_TIMEOUTS, EMBEDDING_PROVIDER, RERANKER_PROVIDER],
})
export class AiSearchModule {}
