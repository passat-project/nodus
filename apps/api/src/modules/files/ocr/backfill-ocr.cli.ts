import 'dotenv/config';

import { Queue } from 'bullmq';
import pg from 'pg';

import { createRedisClient } from '../../../core/redis/redis-connection.js';
import { detectOcrFileKind } from '../text/file-text.triage.js';
import { getFileOcrConfig } from './file-ocr.config.js';
import { FILE_OCR_QUEUE, FILE_OCR_QUEUE_PREFIX, type FileOcrJobData } from './file-ocr.queue.js';

/**
 * CLI-скрипт бэкфилла OCR для существующих вложений писем (#1246).
 *
 * Использование:
 *   pnpm --filter @nodus/api ocr:backfill -- --dry-run
 *   pnpm --filter @nodus/api ocr:backfill -- --limit=200 --delay-ms=200
 *
 * Безопасность:
 * - Берёт только вложения НЕ-конфиденциальных, НЕ-удалённых писем (ADR-0050);
 * - Пропускает заражённые файлы и файлы, у которых уже есть актуальный текст;
 * - Ставит задачи с низким приоритетом хвоста (`OCR_PRIORITY_TAIL`), чтобы
 *   бэкфилл никогда не тормозил свежие входящие письма.
 */

interface BackfillRow {
  file_id: string;
  version: number;
  name: string;
  mime: string;
  size: number;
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
  const limit = parseFlagInt(args, 'limit', 500);
  const delayMs = parseFlagInt(args, 'delay-ms', 100);

  const databaseUrl = process.env.DATABASE_URL;
  const redisUrl = process.env.REDIS_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL не задан');
  if (!dryRun && !redisUrl) throw new Error('REDIS_URL не задан');

  const config = getFileOcrConfig();
  const pool = new pg.Pool({ connectionString: databaseUrl });

  try {
    const { rows } = await pool.query<BackfillRow>(
      `
      SELECT DISTINCT f.id AS file_id, f.version, f.name, f.mime, f.size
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

    const eligible = rows.filter((row) => detectOcrFileKind(row.name, row.mime) !== null);
    console.log(
      `Найдено кандидатов: ${rows.length}, поддерживаемых форматов: ${eligible.length}${dryRun ? ' (dry-run)' : ''}`,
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
        await queue.add(
          'triage',
          {
            kind: 'triage',
            fileId: row.file_id,
            version: row.version,
            sourceKind: 'letter',
          },
          {
            jobId,
            priority: config.priorities.tail,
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
