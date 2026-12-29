import { z } from 'zod';

import { emptyToUndefined, isHttpUrl } from './env-helpers.js';

/**
 * Поля окружения локального семантического поиска (#1251): вынесены из
 * `env.schema.ts` для соблюдения лимита длины файла (I5).
 */
export const searchSemanticEnvFields = {
  SEARCH_SEMANTIC_ENABLED: z.preprocess(emptyToUndefined, z.stringbool().optional()).default(false),
  EMBEDDING_BASE_URL: z
    .preprocess(
      emptyToUndefined,
      z.url().refine(isHttpUrl, 'Допустимы только схемы http:// или https://').optional(),
    )
    .default('http://nodus-embed:8081'),
  EMBEDDING_API_KEY: z.preprocess(emptyToUndefined, z.string().min(16).optional()),
  EMBEDDING_MODEL: z
    .preprocess(emptyToUndefined, z.string().min(1).max(160).optional())
    .default('Qwen3-Embedding-4B-Q4_K_M'),
  EMBEDDING_DIM: z.coerce.number().int().min(64).max(4096).default(1024),
  EMBEDDING_QUERY_INSTRUCTION: z
    .preprocess(emptyToUndefined, z.string().max(1000).optional())
    .default(
      'Instruct: Given a corporate portal search query in Russian or English, retrieve relevant documents, tasks, correspondence, knowledge base articles and messages\\nQuery: ',
    ),
  EMBEDDING_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(45_000),
  EMBEDDING_BATCH_SIZE: z.coerce.number().int().min(1).max(128).default(2),
  SEARCH_SEMANTIC_EMBED_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(5_000),
  RERANKER_BASE_URL: z
    .preprocess(
      emptyToUndefined,
      z.url().refine(isHttpUrl, 'Допустимы только схемы http:// или https://').optional(),
    )
    .default('http://nodus-rerank:8082'),
  RERANKER_API_KEY: z.preprocess(emptyToUndefined, z.string().min(16).optional()),
  RERANKER_MODEL: z
    .preprocess(emptyToUndefined, z.string().min(1).max(160).optional())
    .default('bge-reranker-v2-m3-Q8_0'),
  RERANKER_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(6_000),
  SEARCH_EMBED_MAX_BACKFILL_QUEUE: z.coerce.number().int().min(100).max(200_000).default(15_000),
  SEARCH_EMBED_AUTO_BACKFILL_ENABLED: z
    .preprocess(emptyToUndefined, z.stringbool().optional())
    .default(true),
} as const;
