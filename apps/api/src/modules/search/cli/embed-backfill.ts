import { config as loadEnv } from 'dotenv';
import { fileURLToPath } from 'node:url';

import { searchSourceTypeSchema, type SearchSourceType } from '@nodus/contracts';
import { Queue } from 'bullmq';
import pg from 'pg';

import { prepareJobIdForEnqueue } from '../../../core/redis/bullmq-helpers.js';
import { createRedisClient } from '../../../core/redis/redis-connection.js';
import { CHAT_MIN_VECTOR_CHARS } from '../chunks/search-chunker.js';
import {
  SEARCH_EMBED_PRIORITY,
  SEARCH_EMBED_QUEUE,
  SEARCH_EMBED_QUEUE_PREFIX,
  type SearchEmbedJobData,
} from '../chunks/search-embed.queue.js';

/** Дефолтное имя модели эмбеддингов, согласованное с `AiSearchModule` (#1264). */
const DEFAULT_EMBEDDING_MODEL = 'Qwen3-Embedding-4B-Q4_K_M';

// Подхватываем корневой `.env` монорепозитория (аналогично `reindex.ts`).
loadEnv({ path: fileURLToPath(new URL('../../../../../../.env', import.meta.url)) });

/**
 * Идемпотентный CLI-скрипт бэкфилла векторных чанков `search_chunks` (#1251).
 *
 * Использование:
 *   pnpm --filter @nodus/api search:embed-backfill -- --dry-run
 *   pnpm --filter @nodus/api search:embed-backfill -- --type=kb_page --batch=64
 *   pnpm --filter @nodus/api search:embed-backfill -- --model=Qwen3-Embedding-4B-Q4_K_M --limit=5000
 *
 * Инварианты:
 * - Берёт только НЕ-конфиденциальные строки `search_documents` (`confidential = false`, ADR-0050);
 * - При `--model=...` отбирает документы без чанков или с чанками от другой модели;
 * - Ставит задачи в BullMQ `search-embed` с низким приоритетом `backfill (10)` и дедуп-`jobId`.
 */

interface CandidateRow {
  source_type: SearchSourceType;
  source_id: string;
}

/** Извлекает строковый флаг вида `--name=value`. */
function parseFlagString(args: readonly string[], name: string): string | undefined {
  const prefix = `--${name}=`;
  const hit = args.find((arg) => arg.startsWith(prefix));
  const value = hit?.slice(prefix.length).trim();
  return value ? value : undefined;
}

/** Извлекает целочисленный флаг вида `--name=N`. */
function parseFlagInt(args: readonly string[], name: string, fallback: number): number {
  const raw = parseFlagString(args, name);
  if (!raw) return fallback;
  const num = Number(raw);
  return Number.isFinite(num) && num > 0 ? Math.trunc(num) : fallback;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const typeArg = parseFlagString(args, 'type');
  const modelFilter =
    parseFlagString(args, 'model') ??
    process.env.EMBEDDING_MODEL?.trim() ??
    DEFAULT_EMBEDDING_MODEL;
  const batchSize = Math.min(500, parseFlagInt(args, 'batch', 64));
  const limit = parseFlagInt(args, 'limit', 50_000);

  let sourceType: SearchSourceType | undefined;
  if (typeArg) {
    const parsed = searchSourceTypeSchema.safeParse(typeArg);
    if (!parsed.success) {
      throw new Error(
        `Неизвестный --type=${typeArg}. Допустимы: task|letter|message|project|employee|kb_page`,
      );
    }
    sourceType = parsed.data;
  }

  const databaseUrl = process.env.DATABASE_URL;
  const redisUrl = process.env.REDIS_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL не задан');
  if (!dryRun && !redisUrl) throw new Error('REDIS_URL не задан');

  const pool = new pg.Pool({ connectionString: databaseUrl });
  const redis = dryRun
    ? null
    : createRedisClient(redisUrl!, 'api:cli:search-embed-backfill', {
        maxRetriesPerRequest: null,
      });
  const queue = redis
    ? new Queue<SearchEmbedJobData>(SEARCH_EMBED_QUEUE, {
        connection: redis,
        prefix: SEARCH_EMBED_QUEUE_PREFIX,
      })
    : null;

  try {
    let totalFound = 0;
    let totalEnqueued = 0;
    let cursorType = '';
    let cursorId = '00000000-0000-0000-0000-000000000000';

    while (totalFound < limit) {
      const take = Math.min(batchSize, limit - totalFound);
      const { rows } = await pool.query<CandidateRow>(
        `
        SELECT doc.source_type, doc.source_id
        FROM search_documents doc
        WHERE doc.confidential = false
          AND ($1::text IS NULL OR doc.source_type = $1::text)
          AND NOT (
            doc.source_type = 'message'
            AND char_length(btrim(doc.body)) < $6
            AND cardinality(doc.attachment_file_ids) = 0
          )
          AND (doc.source_type, doc.source_id) > ($2::text, $3::uuid)
          AND NOT EXISTS (
            SELECT 1 FROM search_chunks sc
            WHERE sc.source_type = doc.source_type
              AND sc.source_id = doc.source_id
              AND sc.embedding_model = $4::text
          )
        ORDER BY doc.source_type ASC, doc.source_id ASC
        LIMIT $5
        `,
        [sourceType ?? null, cursorType, cursorId, modelFilter, take, CHAT_MIN_VECTOR_CHARS],
      );

      if (rows.length === 0) break;
      totalFound += rows.length;
      const last = rows[rows.length - 1]!;
      cursorType = last.source_type;
      cursorId = last.source_id;

      if (queue) {
        // Очищаем возможные старые failed-джобы, чтобы BullMQ не проигнорировал повторную постановку (#1264).
        const toAdd = [];
        for (const row of rows) {
          const jobId = `embed-${row.source_type}-${row.source_id}`;
          const state = await prepareJobIdForEnqueue(queue, jobId, {
            priority: SEARCH_EMBED_PRIORITY.backfill,
          });
          if (state === 'ready') {
            toAdd.push({
              name: 'embed-source',
              data: { sourceType: row.source_type, sourceId: row.source_id },
              opts: {
                jobId,
                priority: SEARCH_EMBED_PRIORITY.backfill,
                attempts: 3,
                backoff: { type: 'exponential', delay: 5_000 },
                removeOnComplete: true,
                removeOnFail: 200,
              },
            });
          }
        }
        if (toAdd.length > 0) {
          await queue.addBulk(toAdd);
          totalEnqueued += toAdd.length;
        }
      }
    }

    console.log(
      `search:embed-backfill: кандидатов=${totalFound}, поставлено=${totalEnqueued}` +
        `${sourceType ? `, type=${sourceType}` : ''}` +
        `${modelFilter ? `, model=${modelFilter}` : ''}` +
        `${dryRun ? ' (dry-run)' : ''}`,
    );
  } finally {
    if (queue) await queue.close();
    if (redis) redis.disconnect();
    await pool.end();
  }
}

void main().catch((error: unknown) => {
  console.error('Ошибка search:embed-backfill:', error);
  process.exitCode = 1;
});
