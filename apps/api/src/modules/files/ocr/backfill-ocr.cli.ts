import 'dotenv/config';

import { Queue } from 'bullmq';
import pg from 'pg';

import { createRedisClient } from '../../../core/redis/redis-connection.js';
import { detectOcrFileKind } from '../text/file-text.triage.js';
import { getFileOcrConfig, priorityForSource, type OcrSourceKind } from './file-ocr.config.js';
import { FILE_OCR_QUEUE, FILE_OCR_QUEUE_PREFIX, type FileOcrJobData } from './file-ocr.queue.js';

/**
 * CLI-скрипт бэкфилла OCR для существующих вложений писем и (опционально) чатов (#1246, #1250).
 *
 * Использование:
 *   pnpm --filter @nodus/api ocr:backfill -- --dry-run
 *   pnpm --filter @nodus/api ocr:backfill -- --limit=200 --delay-ms=200
 *   pnpm --filter @nodus/api ocr:backfill -- --include-chat --limit=500
 *
 * Безопасность:
 * - Берёт только вложения НЕ-конфиденциальных, НЕ-удалённых писем (ADR-0050);
 * - При `--include-chat` добавляет PDF/DOCX и растровые картинки живых сообщений чата
 *   (стикеры, видео, голосовые и отсеянные `skipped` исключены);
 * - Ставит задачи с низким приоритетом (`max(tail, priorityForSource)`), чтобы
 *   бэкфилл никогда не тормозил свежие входящие письма.
 */

interface BackfillRow {
  file_id: string;
  version: number;
  name: string;
  mime: string;
  size: number;
  source_kind: OcrSourceKind;
}

function parseFlagInt(args: readonly string[], name: string, fallback: number): number {
  const prefix = `--${name}=`;
  const hit = args.find((arg) => arg.startsWith(prefix));
  if (!hit) return fallback;
  const num = Number(hit.slice(prefix.length));
  return Number.isFinite(num) && num >= 0 ? Math.trunc(num) : fallback;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const includeChat = args.includes('--include-chat');
  const limit = parseFlagInt(args, 'limit', 500);
  const delayMs = parseFlagInt(args, 'delay-ms', 100);

  const databaseUrl = process.env.DATABASE_URL;
  const redisUrl = process.env.REDIS_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL не задан');
  if (!dryRun && !redisUrl) throw new Error('REDIS_URL не задан');

  const config = getFileOcrConfig();
  const pool = new pg.Pool({ connectionString: databaseUrl });

  try {
    const { rows: letterRows } = await pool.query<BackfillRow>(
      `
      SELECT DISTINCT f.id AS file_id, f.version, f.name, f.mime, f.size, 'letter'::text AS source_kind
      FROM letter_attachments la
      JOIN letters l ON l.id = la.letter_id
      JOIN file_objects f ON f.id = la.file_id
      LEFT JOIN file_text_extracts fte ON fte.file_id = f.id AND fte.version = f.version
      WHERE l.deleted_at IS NULL
        AND l.confidential = false
        AND f.deleted_at IS NULL
        AND f.scan_status <> 'infected'
        AND f.size > 0
        AND f.size <= $1
        AND (
          fte.id IS NULL
          OR fte.ocr_status IN ('failed', 'pending', 'partial')
          OR NOT EXISTS (
            SELECT 1 FROM file_text_pages ftp
            WHERE ftp.file_id = f.id AND ftp.version = f.version
          )
        )
      ORDER BY f.id ASC
      LIMIT $2
      `,
      [config.maxFileBytes, limit],
    );

    const remainingLimit = Math.max(0, limit - letterRows.length);
    let chatRows: BackfillRow[] = [];
    if (includeChat && remainingLimit > 0) {
      const chatRes = await pool.query<BackfillRow>(
        `
        SELECT DISTINCT f.id AS file_id, f.version, f.name, f.mime, f.size,
               CASE WHEN ma.kind = 'image' THEN 'chat_image' ELSE 'chat_doc' END AS source_kind
        FROM message_attachments ma
        JOIN messages m ON m.id = ma.message_id
        JOIN conversations c ON c.id = m.conversation_id
        LEFT JOIN letters l_chat ON l_chat.id = c.letter_id AND c.type = 'letter'
        JOIN file_objects f ON f.id = ma.file_id
        LEFT JOIN file_text_extracts fte ON fte.file_id = f.id AND fte.version = f.version
        WHERE ma.message_id IS NOT NULL
          AND ma.kind IN ('file', 'image')
          AND m.deleted_at IS NULL
          AND m.obliterated = false
          AND (
            c.type <> 'letter'
            OR (l_chat.id IS NOT NULL AND l_chat.confidential = false AND l_chat.deleted_at IS NULL)
          )
          AND f.deleted_at IS NULL
          AND f.scan_status <> 'infected'
          AND f.size > 0
          AND f.size <= $1
          AND (
            fte.id IS NULL
            OR fte.ocr_status IN ('failed', 'pending', 'partial')
            OR NOT EXISTS (
              SELECT 1 FROM file_text_pages ftp
              WHERE ftp.file_id = f.id AND ftp.version = f.version
            )
          )
        ORDER BY f.id ASC
        LIMIT $2
        `,
        [config.maxFileBytes, remainingLimit],
      );
      chatRows = chatRes.rows;
    }

    // Дедуплицируем по file_id с приоритетом письма над чатом.
    const byFileId = new Map<string, BackfillRow>();
    for (const row of [...letterRows, ...chatRows]) {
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
      `Найдено кандидатов: ${rows.length} (писем: ${letterRows.length}, чатов: ${chatRows.length}), поддерживаемых форматов: ${eligible.length}${dryRun ? ' (dry-run)' : ''}`,
    );

    if (dryRun || eligible.length === 0) return;

    const redis = createRedisClient(redisUrl!, 'api:cli:ocr-backfill', {
      maxRetriesPerRequest: null,
    });
    const queue = new Queue<FileOcrJobData>(FILE_OCR_QUEUE, {
      connection: redis,
      prefix: FILE_OCR_QUEUE_PREFIX,
    });

    try {
      let enqueued = 0;
      for (const row of eligible) {
        const jobId = `ocr-triage-${row.file_id}-v${row.version}`;
        const priority = Math.max(
          config.priorities.tail,
          priorityForSource(config, row.source_kind),
        );
        await queue.add(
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
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
      }
      console.log(`Поставлено в очередь file-ocr: ${enqueued}`);
    } finally {
      await queue.close();
      redis.disconnect();
    }
  } finally {
    await pool.end();
  }
}

void main().catch((error: unknown) => {
  console.error('Ошибка бэкфилла OCR:', error);
  process.exitCode = 1;
});
