import { config as loadEnv } from 'dotenv';
import { fileURLToPath } from 'node:url';

import { searchSourceTypeSchema, type SearchSourceType } from '@nodus/contracts';
import { Queue } from 'bullmq';
import pg from 'pg';

import { DEFAULT_EMBEDDING_MODEL } from '../../../core/ai-search/ai-search.module.js';
import { prepareJobIdForEnqueue } from '../../../core/redis/bullmq-helpers.js';
import { createRedisClient } from '../../../core/redis/redis-connection.js';
import {
  resolveMaxBackfillQueue,
  SEARCH_EMBED_PRIORITY,
  SEARCH_EMBED_QUEUE,
  SEARCH_EMBED_QUEUE_PREFIX,
  type SearchEmbedJobData,
} from '../chunks/search-embed.queue.js';

// Подхватываем корневой `.env` монорепозитория (аналогично `reindex.ts`).
loadEnv({ path: fileURLToPath(new URL('../../../../../../.env', import.meta.url)) });

/**
 * Идемпотентный CLI-скрипт бэкфилла векторных чанков `search_chunks` (#1251, #1269).
 *
 * Использование:
 *   pnpm --filter @nodus/api search:embed-backfill -- --dry-run
 *   pnpm --filter @nodus/api search:embed-backfill -- --type=kb_page --batch=64
 *   pnpm --filter @nodus/api search:embed-backfill -- --type=message --force-chats
 *   pnpm --filter @nodus/api search:embed-backfill -- --model=Qwen3-Embedding-4B-Q4_K_M --limit=5000
 *
 * Инварианты:
 * - Берёт только НЕ-конфиденциальные строки `search_documents` (`confidential = false`, ADR-0050);
 * - Для вложений сообщений отбирает только файлы с готовым непустым OCR в `file_text_pages` (≥ 8 знаков),
 *   исключая бесконечный ре-энкью фото без текста;
 * - Для бесед чата учитывает `modelFilter` (пропускает уже проиндексированные эпизодами беседы,
 *   если не передан `--force-chats`) и использует параллельную проверку `jobId` в Redis пачками по 16.
 */

interface CandidateRow {
  source_type: SearchSourceType;
  source_id: string;
}

interface ConversationCandidateRow {
  conversation_id: string;
}

/** Максимум параллельных обращений `prepareJobIdForEnqueue` к Redis внутри батча. */
const REDIS_PREPARE_CONCURRENCY = 16;

/** Извлекает строковый флаг вида `--name=value`. */
function parseFlagString(args: readonly string[], name: string): string | undefined {
  const prefix = `--${name}=`;
  const hit = args.find((arg) => arg.startsWith(prefix));
  const value = hit?.slice(prefix.length).trim();
  return value ? value : undefined;
}

/** Извлекает положительный целочисленный флаг вида `--name=N` (≥ 1). */
function parseFlagInt(args: readonly string[], name: string, fallback: number): number {
  const raw = parseFlagString(args, name);
  if (!raw) return fallback;
  const num = Number(raw);
  return Number.isFinite(num) && Math.trunc(num) >= 1 ? Math.trunc(num) : fallback;
}

/** Базовые опции задач бэкфилла в BullMQ `search-embed`. */
function backfillJobOpts(jobId: string) {
  return {
    jobId,
    priority: SEARCH_EMBED_PRIORITY.backfill,
    attempts: 3,
    backoff: { type: 'exponential' as const, delay: 5_000 },
    removeOnComplete: true,
    removeOnFail: 200,
  };
}

/** Определяет готовые к постановке задачи с ограниченным параллелизмом RTT к Redis. */
async function filterReadyJobs<T extends { jobId: string }>(
  queue: Queue<SearchEmbedJobData>,
  items: readonly T[],
): Promise<T[]> {
  const ready: T[] = [];
  for (let i = 0; i < items.length; i += REDIS_PREPARE_CONCURRENCY) {
    const slice = items.slice(i, i + REDIS_PREPARE_CONCURRENCY);
    const states = await Promise.all(
      slice.map((item) =>
        prepareJobIdForEnqueue(queue, item.jobId, {
          priority: SEARCH_EMBED_PRIORITY.backfill,
          removeCompleted: true,
        }),
      ),
    );
    for (let j = 0; j < slice.length; j++) {
      if (states[j] === 'ready') ready.push(slice[j]!);
    }
  }
  return ready;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const forceChats = args.includes('--force-chats');
  const semanticRaw = process.env.SEARCH_SEMANTIC_ENABLED?.trim().toLowerCase();
  const semanticEnabled =
    semanticRaw === '1' || semanticRaw === 'true' || semanticRaw === 'yes' || semanticRaw === 'on';
  if (!dryRun && !semanticEnabled) {
    console.warn(
      'search:embed-backfill: SEARCH_SEMANTIC_ENABLED не включён — постановка в Redis пропущена (используйте --dry-run для предпросмотра).',
    );
    return;
  }
  const typeArg = parseFlagString(args, 'type');
  const modelFilter =
    parseFlagString(args, 'model') ||
    process.env.EMBEDDING_MODEL?.trim() ||
    DEFAULT_EMBEDDING_MODEL;
  const batchSize = Math.min(500, parseFlagInt(args, 'batch', 64));
  const limit = parseFlagInt(args, 'limit', 50_000);
  const maxQueueDepth = parseFlagInt(args, 'max-queue', resolveMaxBackfillQueue());

  let sourceType: SearchSourceType | undefined;
  if (typeArg) {
    const parsed = searchSourceTypeSchema.safeParse(typeArg);
    if (!parsed.success) {
      throw new Error(
        `Неизвестный --type=${typeArg}. Допустимы: task|letter|message|project|project_node|employee|kb_page|file`,
      );
    }
    sourceType = parsed.data;
  }

  const databaseUrl = process.env.DATABASE_URL;
  const redisUrl = process.env.REDIS_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL не задан');
  if (!dryRun && !redisUrl) throw new Error('REDIS_URL не задан');

  let pool: pg.Pool | null = null;
  let redis: ReturnType<typeof createRedisClient> | null = null;
  let queue: Queue<SearchEmbedJobData> | null = null;

  try {
    pool = new pg.Pool({ connectionString: databaseUrl });
    redis = dryRun
      ? null
      : createRedisClient(redisUrl!, 'api:cli:search-embed-backfill', {
          maxRetriesPerRequest: null,
        });
    queue = redis
      ? new Queue<SearchEmbedJobData>(SEARCH_EMBED_QUEUE, {
          connection: redis,
          prefix: SEARCH_EMBED_QUEUE_PREFIX,
        })
      : null;
    let totalFound = 0;
    let totalEnqueued = 0;
    let cursorType = '';
    let cursorId = '00000000-0000-0000-0000-000000000000';

    // 1. Сущности (не `message`) + сообщения с вложениями, у которых есть готовый текст ≥ 8 знаков в `file_text_pages`.
    while (totalFound < limit) {
      const take = Math.min(batchSize, limit - totalFound);
      const { rows } = await pool.query<CandidateRow>(
        `
        SELECT doc.source_type, doc.source_id
        FROM search_documents doc
        WHERE doc.confidential = false
          AND doc.ai_excluded = false
          AND ($1::text IS NULL OR doc.source_type = $1::text)
          AND (doc.source_type, doc.source_id) > ($2::text, $3::uuid)
          AND (
            (
              doc.source_type <> 'message'
              AND NOT EXISTS (
                SELECT 1 FROM search_chunks sc
                WHERE sc.source_type = doc.source_type
                  AND sc.source_id = doc.source_id
                  AND sc.file_id IS NULL
                  AND sc.embedding_model = $4::text
              )
            )
            OR (
              cardinality(doc.attachment_file_ids) > 0
              AND (
                SELECT count(*) FROM search_chunks sc_cap
                WHERE sc_cap.source_type = doc.source_type
                  AND sc_cap.source_id = doc.source_id
                  AND sc_cap.embedding_model = $4::text
                  AND (doc.source_type <> 'message' OR sc_cap.file_id IS NOT NULL)
              ) < 400
              AND EXISTS (
                SELECT 1
                FROM file_text_pages ftp
                JOIN file_objects fo ON fo.id = ftp.file_id
                WHERE ftp.file_id = ANY(doc.attachment_file_ids)
                  AND ftp.version = fo.version
                  AND fo.deleted_at IS NULL
                  AND fo.scan_status <> 'infected'
                  AND ftp.ocr_status = 'ready'
                  AND char_length(btrim(ftp.text, E' \t\r\n')) >= 8
                  AND NOT EXISTS (
                    SELECT 1 FROM search_chunks sc
                    WHERE sc.source_type = doc.source_type
                      AND sc.source_id = doc.source_id
                      AND sc.file_id = ftp.file_id
                      AND sc.embedding_model = $4::text
                  )
              )
            )
          )
        ORDER BY doc.source_type ASC, doc.source_id ASC
        LIMIT $5
        `,
        [sourceType ?? null, cursorType, cursorId, modelFilter, take],
      );

      if (rows.length === 0) break;
      totalFound += rows.length;
      const last = rows[rows.length - 1]!;
      cursorType = last.source_type;
      cursorId = last.source_id;

      if (queue) {
        const counts = await queue.getJobCounts('wait', 'prioritized');
        const depth = (counts.wait ?? 0) + (counts.prioritized ?? 0);
        if (depth >= maxQueueDepth) {
          console.warn(
            `search:embed-backfill: достигнут лимит очереди Redis (${depth} >= ${maxQueueDepth}) — остановка без переполнения (#1861).`,
          );
          break;
        }
        const ready = await filterReadyJobs(
          queue,
          rows.map((row) => ({
            jobId: `embed-${row.source_type}-${row.source_id}`,
            row,
          })),
        );
        if (ready.length > 0) {
          await queue.addBulk(
            ready.map(({ jobId, row }) => ({
              name: 'embed-source',
              data: {
                kind: 'source' as const,
                sourceType: row.source_type,
                sourceId: row.source_id,
              },
              opts: backfillJobOpts(jobId),
            })),
          );
          totalEnqueued += ready.length;
        }
      }
    }

    // 2. Беседы чата для пересборки эпизодов и тредов (учитывает `modelFilter` и `--force-chats`, #1269).
    let conversationsFound = 0;
    let conversationsEnqueued = 0;
    const remainingBudget = Math.max(0, limit - totalFound);
    if ((!sourceType || sourceType === 'message') && remainingBudget > 0) {
      let convCursor = '00000000-0000-0000-0000-000000000000';
      while (conversationsFound < remainingBudget) {
        if (queue) {
          const counts = await queue.getJobCounts('wait', 'prioritized', 'delayed');
          const depth = (counts.wait ?? 0) + (counts.prioritized ?? 0) + (counts.delayed ?? 0);
          if (depth >= maxQueueDepth) {
            console.log(
              `search:embed-backfill: очередь search-embed достигла порога ${depth}/${maxQueueDepth} — бэкфилл бесед остановлен (защита Redis от OOM, #1861)`,
            );
            break;
          }
        }
        const take = Math.min(batchSize, remainingBudget - conversationsFound);
        const { rows } = await pool.query<ConversationCandidateRow>(
          `
          WITH convs AS (
            SELECT DISTINCT doc.conversation_id
            FROM search_documents doc
            WHERE doc.source_type = 'message'
              AND doc.confidential = false
              AND doc.ai_excluded = false
              AND doc.conversation_id IS NOT NULL
              AND doc.conversation_id > $1::uuid
          )
          SELECT c.conversation_id
          FROM convs c
          WHERE $2::boolean = true
            OR NOT EXISTS (
              SELECT 1 FROM search_chat_backfill_state st
              WHERE st.conversation_id = c.conversation_id
                AND st.embedding_model = $3::text
            )
          ORDER BY c.conversation_id ASC
          LIMIT $4
          `,
          [convCursor, forceChats, modelFilter, take],
        );
        if (rows.length === 0) break;
        conversationsFound += rows.length;
        convCursor = rows[rows.length - 1]!.conversation_id;

        if (queue) {
          const ready = await filterReadyJobs(
            queue,
            rows.map((row) => ({
              jobId: `embed-chat-backfill-${row.conversation_id}`,
              conversationId: row.conversation_id,
            })),
          );
          if (ready.length > 0) {
            await queue.addBulk(
              ready.map(({ jobId, conversationId }) => ({
                name: 'embed-chat-backfill',
                data: { kind: 'chat-conversation-backfill' as const, conversationId },
                opts: backfillJobOpts(jobId),
              })),
            );
            conversationsEnqueued += ready.length;
          }
        }
      }
    }

    console.log(
      `search:embed-backfill: документов=${totalFound} (поставлено=${totalEnqueued}), ` +
        `бесед чата=${conversationsFound} (поставлено=${conversationsEnqueued})` +
        `${sourceType ? `, type=${sourceType}` : ''}` +
        `${forceChats ? ', force-chats' : ''}` +
        `${modelFilter ? `, model=${modelFilter}` : ''}` +
        `${dryRun ? ' (dry-run)' : ''}`,
    );
  } finally {
    if (queue) await queue.close();
    if (redis) redis.disconnect();
    if (pool) await pool.end();
  }
}

void main().catch((error: unknown) => {
  console.error('Ошибка search:embed-backfill:', error);
  process.exitCode = 1;
});
