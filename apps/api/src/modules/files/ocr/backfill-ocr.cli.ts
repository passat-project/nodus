import { config as loadEnv } from 'dotenv';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Queue } from 'bullmq';
import pg from 'pg';

// Подгружаем корневой `.env` монорепо (при `pnpm --filter @nodus/api ocr:backfill` cwd = apps/api, #1264).
loadEnv({ path: fileURLToPath(new URL('../../../../../../.env', import.meta.url)) });
loadEnv();

import { prepareJobIdForEnqueue } from '../../../core/redis/bullmq-helpers.js';
import { createRedisClient } from '../../../core/redis/redis-connection.js';
import { detectOcrFileKind } from '../text/file-text.triage.js';
import { getFileOcrConfig, priorityForSource, type OcrSourceKind } from './file-ocr.config.js';
import { FILE_OCR_QUEUE, FILE_OCR_QUEUE_PREFIX, type FileOcrJobData } from './file-ocr.queue.js';

/**
 * CLI-скрипт бэкфилла OCR для существующих вложений писем, чатов и БЗ (#1246, #1250, #1264).
 *
 * Использование:
 *   pnpm --filter @nodus/api ocr:backfill -- --dry-run
 *   pnpm --filter @nodus/api ocr:backfill -- --limit=200 --delay-ms=200
 *   pnpm --filter @nodus/api ocr:backfill -- --include-chat --include-kb --include-failed --after-id=<uuid>
 *
 * Безопасность:
 * - Берёт только вложения НЕ-конфиденциальных, НЕ-удалённых писем и задач (ADR-0050);
 * - Исключает технические роли писем (`source`/`body`) и `inline`-картинки подписей;
 * - Фильтр поддерживаемых форматов (PDF/DOCX/изображения) выполняется в SQL с курсорной
 *   пагинацией по `f.id`, чтобы не-OCR файлы (DWG/XLSX/ZIP) не съедали `--limit`;
 * - Перед `queue.add` зачищает застрявший `failed`/`completed` job с тем же `jobId`.
 */

interface BackfillRow {
  file_id: string;
  version: number;
  name: string;
  mime: string;
  size: number;
  source_kind: OcrSourceKind;
}

/** SQL-предикат поддерживаемых OCR-форматов (PDF, DOCX, растровые сканы/фото) для отсечки в БД. */
const SUPPORTED_OCR_FORMAT_SQL = `(
  lower(f.mime) IN (
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'image/png', 'image/jpeg', 'image/jpg', 'image/webp',
    'image/tiff', 'image/x-tiff', 'image/bmp', 'image/x-ms-bmp',
    'image/heic', 'image/heif'
  )
  OR lower(f.name) ~ '\\.(pdf|docx|png|jpe?g|webp|tiff?|bmp|heic|heif)$'
)`;

/** Размер одного SQL-батча при курсорном сканировании кандидатов. */
const CURSOR_BATCH_SIZE = 200;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** SQL-предикат отбора файлов, которым нужен OCR (вкл. pre-OCR сканы `none`, #1264). */
function buildNeedsOcrSql(includeFailed: boolean): string {
  const statuses = includeFailed ? "'failed', 'pending', 'partial'" : "'pending', 'partial'";
  return `(
    fte.id IS NULL
    OR fte.ocr_status IN (${statuses})
    OR (
      fte.ocr_status = 'none'
      AND jsonb_typeof(fte.scanned_pages) = 'array'
      AND jsonb_array_length(fte.scanned_pages) > 0
    )
    OR NOT EXISTS (
      SELECT 1 FROM file_text_pages ftp WHERE ftp.file_id = f.id AND ftp.version = f.version
    )
  )`;
}

function parseFlagInt(args: readonly string[], name: string, fallback: number): number {
  const prefix = `--${name}=`;
  const hit = args.find((arg) => arg.startsWith(prefix));
  if (!hit) return fallback;
  const num = Number(hit.slice(prefix.length));
  return Number.isFinite(num) && num >= 0 ? Math.trunc(num) : fallback;
}

function parseAfterId(args: readonly string[]): string {
  const hit = args.find((arg) => arg.startsWith('--after-id='));
  if (!hit) return '00000000-0000-0000-0000-000000000000';
  const raw = hit.slice('--after-id='.length).trim();
  if (!UUID_RE.test(raw)) throw new Error(`Некорректный --after-id: ${raw}`);
  return raw;
}

/** Курсорно вычитывает до `limit` кандидатов по переданному SQL-запросу с условием `f.id > $2`. */
async function scanCandidates(
  pool: Pick<pg.Pool, 'query'>,
  sql: string,
  maxFileBytes: number,
  limit: number,
  startCursor: string,
): Promise<BackfillRow[]> {
  if (limit <= 0) return [];
  const collected: BackfillRow[] = [];
  let cursor = startCursor;
  while (collected.length < limit) {
    const batchSize = Math.min(CURSOR_BATCH_SIZE, limit - collected.length);
    const { rows } = await pool.query<BackfillRow>(sql, [maxFileBytes, cursor, batchSize]);
    if (rows.length === 0) break;
    collected.push(...rows);
    cursor = rows[rows.length - 1]!.file_id;
    if (rows.length < batchSize) break;
  }
  return collected;
}

/** Зависимости бэкфилла OCR (инжектируются в юнит-тестах без реальных PG/Redis). */
export interface OcrBackfillDeps {
  createPool?: (databaseUrl: string) => Pick<pg.Pool, 'query' | 'end'>;
  createQueue?: (redisUrl: string) => {
    queue: Pick<Queue<FileOcrJobData>, 'add' | 'getJob' | 'close'>;
    close: () => Promise<void>;
  };
  env?: NodeJS.ProcessEnv;
}

/** Выполняет один прогон CLI-бэкфилла OCR с курсорной пагинацией и дедупликацией `jobId` (#1264). */
export async function runOcrBackfill(
  args: readonly string[],
  deps: OcrBackfillDeps = {},
): Promise<{ candidates: number; eligible: number; enqueued: number }> {
  const env = deps.env ?? process.env;
  const dryRun = args.includes('--dry-run');
  const includeChat = args.includes('--include-chat');
  const includeKb = args.includes('--include-kb');
  const includeFailed = args.includes('--include-failed');
  const limit = parseFlagInt(args, 'limit', 500);
  const delayMs = parseFlagInt(args, 'delay-ms', 100);
  const startCursor = parseAfterId(args);
  const needsOcrSql = buildNeedsOcrSql(includeFailed);

  const databaseUrl = env.DATABASE_URL;
  const redisUrl = env.REDIS_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL не задан');
  if (!dryRun && !redisUrl) throw new Error('REDIS_URL не задан');

  const config = getFileOcrConfig(env);
  const pool = deps.createPool
    ? deps.createPool(databaseUrl)
    : new pg.Pool({ connectionString: databaseUrl });

  try {
    const letterSql = `
      SELECT DISTINCT ON (f.id) f.id AS file_id, f.version, f.name, f.mime, f.size,
             'letter'::text AS source_kind
      FROM letter_attachments la
      JOIN letters l ON l.id = la.letter_id
      JOIN file_objects f ON f.id = la.file_id
      LEFT JOIN file_text_extracts fte ON fte.file_id = f.id AND fte.version = f.version
      WHERE l.deleted_at IS NULL
        AND l.confidential = false
        AND la.role NOT IN ('source', 'body')
        AND la.inline = false
        AND f.deleted_at IS NULL
        AND f.scan_status <> 'infected'
        AND f.size > 0
        AND f.size <= $1
        AND f.id > $2::uuid
        AND ${SUPPORTED_OCR_FORMAT_SQL}
        AND ${needsOcrSql}
      ORDER BY f.id ASC
      LIMIT $3
    `;
    const letterRows = await scanCandidates(
      pool,
      letterSql,
      config.maxFileBytes,
      limit,
      startCursor,
    );

    let kbRows: BackfillRow[] = [];
    const afterLettersLimit = Math.max(0, limit - letterRows.length);
    if (includeKb && afterLettersLimit > 0) {
      const kbSql = `
        SELECT DISTINCT ON (f.id) f.id AS file_id, f.version, f.name, f.mime, f.size,
               'document'::text AS source_kind
        FROM kb_page_files kpf
        JOIN kb_pages kp ON kp.id = kpf.page_id
        JOIN kb_spaces ks ON ks.id = kp.space_id
        JOIN file_objects f ON f.id = kpf.file_id
        LEFT JOIN file_text_extracts fte ON fte.file_id = f.id AND fte.version = f.version
        WHERE kp.kind = 'page' AND kp.status = 'published' AND ks.archived_at IS NULL
          AND f.deleted_at IS NULL AND f.scan_status <> 'infected'
          AND f.size > 0 AND f.size <= $1 AND f.id > $2::uuid
          AND ${SUPPORTED_OCR_FORMAT_SQL}
          AND ${needsOcrSql}
        ORDER BY f.id ASC
        LIMIT $3
      `;
      kbRows = await scanCandidates(
        pool,
        kbSql,
        config.maxFileBytes,
        afterLettersLimit,
        startCursor,
      );
    }

    let chatRows: BackfillRow[] = [];
    const remainingLimit = Math.max(0, afterLettersLimit - kbRows.length);
    if (includeChat && remainingLimit > 0) {
      const chatSql = `
        SELECT DISTINCT ON (f.id) f.id AS file_id, f.version, f.name, f.mime, f.size,
               CASE WHEN ma.kind = 'image' THEN 'chat_image' ELSE 'chat_doc' END AS source_kind
        FROM message_attachments ma
        JOIN messages m ON m.id = ma.message_id
        JOIN conversations c ON c.id = m.conversation_id
        LEFT JOIN letters l_chat ON l_chat.id = c.letter_id AND c.type = 'letter'
        LEFT JOIN tasks t_chat ON t_chat.id = c.task_id AND c.type = 'task'
        JOIN file_objects f ON f.id = ma.file_id
        LEFT JOIN file_text_extracts fte ON fte.file_id = f.id AND fte.version = f.version
        WHERE ma.message_id IS NOT NULL AND ma.kind IN ('file', 'image')
          AND m.deleted_at IS NULL AND m.obliterated = false
          AND (c.type <> 'letter' OR (l_chat.id IS NOT NULL AND l_chat.confidential = false AND l_chat.deleted_at IS NULL))
          AND (c.type <> 'task' OR (t_chat.id IS NOT NULL AND t_chat.confidential = false AND t_chat.deleted_at IS NULL))
          AND f.deleted_at IS NULL AND f.scan_status <> 'infected'
          AND f.size > 0 AND f.size <= $1 AND f.id > $2::uuid
          AND ${SUPPORTED_OCR_FORMAT_SQL}
          AND ${needsOcrSql}
        ORDER BY f.id ASC
        LIMIT $3
      `;
      chatRows = await scanCandidates(
        pool,
        chatSql,
        config.maxFileBytes,
        remainingLimit,
        startCursor,
      );
    }

    // Дедуплицируем по file_id с приоритетом: письмо → БЗ → чат.
    const byFileId = new Map<string, BackfillRow>();
    for (const row of [...letterRows, ...kbRows, ...chatRows]) {
      if (!byFileId.has(row.file_id)) byFileId.set(row.file_id, row);
    }
    const rows = [...byFileId.values()];
    const eligible = rows.flatMap((row) => {
      const fileKind = detectOcrFileKind(row.name, row.mime);
      if (!fileKind) return [];
      // Растровое изображение, отправленное в чат как файл без сжатия, тоже идёт через `chat_image`.
      const sourceKind: OcrSourceKind =
        row.source_kind === 'chat_doc' && fileKind === 'image' ? 'chat_image' : row.source_kind;
      return [{ ...row, source_kind: sourceKind }];
    });
    console.log(
      `Найдено кандидатов: ${rows.length} (писем: ${letterRows.length}, БЗ: ${kbRows.length}, чатов: ${chatRows.length}), поддерживаемых форматов: ${eligible.length}${dryRun ? ' (dry-run)' : ''}`,
    );

    if (dryRun || eligible.length === 0) {
      return { candidates: rows.length, eligible: eligible.length, enqueued: 0 };
    }

    const queueHandle = deps.createQueue
      ? deps.createQueue(redisUrl!)
      : (() => {
          const redis = createRedisClient(redisUrl!, 'api:cli:ocr-backfill', {
            maxRetriesPerRequest: null,
          });
          const q = new Queue<FileOcrJobData>(FILE_OCR_QUEUE, {
            connection: redis,
            prefix: FILE_OCR_QUEUE_PREFIX,
          });
          return {
            queue: q,
            close: async () => {
              await q.close();
              redis.disconnect();
            },
          };
        })();

    try {
      let enqueued = 0;
      for (const row of eligible) {
        const jobId = `ocr-triage-${row.file_id}-v${row.version}`;
        const priority = Math.max(
          config.priorities.tail,
          priorityForSource(config, row.source_kind),
        );
        const action = await prepareJobIdForEnqueue(queueHandle.queue, jobId, {
          removeCompleted: true,
          priority,
        });
        if (action !== 'ready') continue;
        await queueHandle.queue.add(
          'triage',
          {
            kind: 'triage',
            fileId: row.file_id,
            version: row.version,
            sourceKind: row.source_kind,
          },
          {
            jobId,
            priority,
            attempts: 3,
            backoff: { type: 'exponential', delay: 5_000 },
            removeOnComplete: true,
            removeOnFail: 200,
          },
        );
        enqueued += 1;
        if (delayMs > 0) {
          await new Promise((resolveDelay) => setTimeout(resolveDelay, delayMs));
        }
      }
      console.log(`Поставлено в очередь file-ocr: ${enqueued}`);
      return { candidates: rows.length, eligible: eligible.length, enqueued };
    } finally {
      await queueHandle.close();
    }
  } finally {
    await pool.end();
  }
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isEntrypoint) {
  void runOcrBackfill(process.argv.slice(2)).catch((error: unknown) => {
    console.error('Ошибка бэкфилла OCR:', error);
    process.exitCode = 1;
  });
}
