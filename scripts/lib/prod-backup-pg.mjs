// Потоковый дамп и изолированная проверка восстановления PostgreSQL для `scripts/prod-backup.mjs` (#472, #1221, #1706 W17-24).
// Вынесены в отдельный модуль, чтобы соблюдать лимит размера файла (I5).

import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  createReadStream,
  createWriteStream,
  existsSync,
  readdirSync,
  renameSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';

import {
  createByteLimitTransform,
  parseBackupFile,
  parseMigrationCount,
  verifyChecksumRecord,
} from './prod-backup.mjs';
import {
  fileSha256,
  forceRemoveContainer,
  isBrokenPipeError,
  readChecksums,
  safeUnlink,
  waitExit,
} from './prod-backup-io.mjs';
import { sanitizeEnv } from './prod-deploy-io.mjs';

const PG_CONTAINER = 'nodus_postgres';
/** Запасной образ PostgreSQL 18 + pgvector для проверки бэкапа, если контейнер остановлен (#1251). */
const FALLBACK_PG_IMAGE = 'pgvector/pgvector:0.8.7-pg18';
const MIN_BACKUP_BYTES = 128;
const GIB = 1024 * 1024 * 1024;
/** Потолок распаковки SQL при verify по умолчанию (64 ГиБ — защита от gzip-бомбы без ложных срабатываний на крупных БД, #1864). */
export const DEFAULT_MAX_VERIFY_SQL_BYTES = 64 * GIB;
/**
 * Пересчитываемые таблицы поиска и векторов, данные которых исключаются из лёгкого `lite`-дампа
 * (схема и индексы сохраняются). Дорогие таблицы OCR `file_text_pages` и `file_text_extracts`
 * намеренно НЕ исключаются (#1864).
 */
export const SEARCH_EXCLUDED_TABLES = Object.freeze([
  'public.search_chunks',
  'public.search_documents',
  'public.search_document_files',
  'public.search_tombstones',
  'public.search_chat_backfill_state',
]);
/** Таймаут выполнения `pg_dump` и изолированной проверки `verify` (30 мин, W17-24). */
export const DEFAULT_DUMP_TIMEOUT_MS = 30 * 60_000;
export const DEFAULT_VERIFY_TIMEOUT_MS = 30 * 60_000;

/** Вычисляет потолок распаковки SQL при `verify` в байтах (1..512 ГиБ, дефолт 64 ГиБ, #1864). */
export function resolveMaxVerifySqlBytes(rawGb, env = process.env) {
  const candidate = rawGb ?? env.NODUS_BACKUP_MAX_VERIFY_SQL_GB;
  if (candidate === undefined || candidate === null || candidate === '') {
    return DEFAULT_MAX_VERIFY_SQL_BYTES;
  }
  const gb = Number(candidate);
  if (!Number.isFinite(gb) || gb < 1 || gb > 512) {
    throw new Error(`некорректный лимит --max-verify-sql-gb «${candidate}» (допустимо 1..512 ГиБ)`);
  }
  return Math.round(gb * GIB);
}

/** Собирает аргументы `docker exec … pg_dump` с поддержкой лёгкого (`lite`) и полного (`full`) режима (#1864). */
export function buildPgDumpArgs({ pgUser, pgDb, includeSearchData = false }) {
  const excludeArgs = includeSearchData
    ? []
    : SEARCH_EXCLUDED_TABLES.map((table) => `--exclude-table-data=${table}`);
  return [
    'exec',
    '-e',
    'PGPASSWORD',
    PG_CONTAINER,
    'pg_dump',
    '--lock-wait-timeout=60000',
    ...excludeArgs,
    '-U',
    pgUser,
    pgDb,
  ];
}

/** Потоковый сжатый дамп PostgreSQL без загрузки в RAM + `--lock-wait-timeout` и таймаут (W17-24, #1864). */
export async function dumpPostgresStream({
  pgUser,
  pgPass,
  pgDb,
  outPath,
  includeSearchData = false,
  timeoutMs = DEFAULT_DUMP_TIMEOUT_MS,
}) {
  const tmpPath = `${outPath}.tmp-${randomBytes(8).toString('hex')}`;
  const child = spawn('docker', buildPgDumpArgs({ pgUser, pgDb, includeSearchData }), {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...sanitizeEnv(), PGPASSWORD: pgPass },
  });
  const stderrChunks = [];
  child.stderr.on('data', (chunk) => stderrChunks.push(chunk));
  let timedOut = false;
  let forceKillTimer = null;
  const timeoutTimer = setTimeout(() => {
    timedOut = true;
    if (child.exitCode === null) child.kill('SIGTERM');
    forceKillTimer = setTimeout(() => {
      if (child.exitCode === null) child.kill('SIGKILL');
    }, 5_000);
    forceKillTimer.unref?.();
  }, timeoutMs);
  timeoutTimer.unref?.();
  const exitPromise = waitExit(child);

  const hash = createHash('sha256');
  const hasher = new PassThrough();
  hasher.on('data', (chunk) => hash.update(chunk));

  try {
    const [pipeRes, exitRes] = await Promise.allSettled([
      pipeline(
        child.stdout,
        createGzip({ level: 6 }),
        hasher,
        createWriteStream(tmpPath, { flags: 'wx', mode: 0o600 }),
      ),
      exitPromise,
    ]);
    if (timedOut) {
      throw new Error(`pg_dump превысил таймаут (${Math.round(timeoutMs / 1000)} с)`);
    }
    const code = exitRes.status === 'fulfilled' ? exitRes.value : 1;
    const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();
    if (code !== 0) {
      throw new Error(`pg_dump завершился с кодом ${code}: ${stderr || 'нет подробностей'}`);
    }
    if (pipeRes.status === 'rejected') throw pipeRes.reason;
    if (exitRes.status === 'rejected') throw exitRes.reason;
    const size = statSync(tmpPath).size;
    if (size < MIN_BACKUP_BYTES) {
      throw new Error(`дамп подозрительно мал (${size} байт) — сохранение отменено`);
    }
    try {
      chmodSync(tmpPath, 0o600);
    } catch {
      // Windows ACL наследуется от каталога бэкапов.
    }
    renameSync(tmpPath, outPath);
    return hash.digest('hex');
  } catch (error) {
    if (child.exitCode === null) child.kill('SIGTERM');
    await exitPromise.catch(() => 1);
    safeUnlink(tmpPath);
    throw error;
  } finally {
    clearTimeout(timeoutTimer);
    if (forceKillTimer) clearTimeout(forceKillTimer);
  }
}

/**
 * Изолированная потоковая проверка восстановления последнего дампа в `--network none --user postgres`
 * с явным таймаутом и принудительной очисткой контейнера при зависании (W17-24).
 */
export async function verifyLatestBackup({
  backupRoot,
  checksumPath,
  pgUser,
  dryRun,
  allowUnverified,
  maxVerifySqlBytes = DEFAULT_MAX_VERIFY_SQL_BYTES,
  timeoutMs = DEFAULT_VERIFY_TIMEOUT_MS,
}) {
  const dailyDir = join(backupRoot, 'daily');
  const searchDir = existsSync(dailyDir) ? dailyDir : backupRoot;
  if (!existsSync(searchDir)) throw new Error(`каталог бэкапов ${searchDir} не существует`);

  const latest = readdirSync(searchDir)
    .map(parseBackupFile)
    .filter(Boolean)
    .sort((a, b) => b.date.getTime() - a.date.getTime())[0];
  if (!latest) throw new Error(`в ${searchDir} нет файлов бэкапа (*.sql.gz)`);

  const filePath = join(searchDir, latest.name);
  const size = statSync(filePath).size;
  if (size < MIN_BACKUP_BYTES) throw new Error(`файл ${filePath} слишком мал (${size} байт)`);

  const actualSha256 = await fileSha256(filePath);
  const registry = readChecksums(checksumPath);
  const check = verifyChecksumRecord({
    filename: latest.name,
    actualSha256,
    registry,
    allowUnverified,
  });

  if (dryRun) {
    console.log(`prod-backup: dry-run (verify)`);
    console.log(
      `  кандидат: ${filePath} (${size} байт, sha256=${actualSha256.slice(0, 12)}…, реестр: ${check.reason}, лимит SQL: ${Math.round(maxVerifySqlBytes / GIB)} ГиБ)`,
    );
    return;
  }

  const verifyScript = [
    'set -e',
    'initdb -D /tmp/pgdata >/dev/null 2>&1',
    'pg_ctl -D /tmp/pgdata -l /tmp/pg.log -o "-k /tmp -c listen_addresses=" start >/dev/null 2>&1',
    'if [ "$VERIFY_PG_USER" != "postgres" ]; then createuser -h /tmp -s "$VERIFY_PG_USER"; fi',
    'createdb -h /tmp -O "$VERIFY_PG_USER" verify',
    'psql -X -q -v ON_ERROR_STOP=1 -h /tmp -d verify >/dev/null',
    'psql -X -t -A -h /tmp -d verify -c \'SELECT count(*) FROM "_prisma_migrations";\'',
  ].join('; ');

  const pgImage = resolveVerifyPgImage();
  const containerName = `nodus_backup_verify_${randomBytes(4).toString('hex')}`;
  const child = spawn(
    'docker',
    [
      'run',
      '--rm',
      '--name',
      containerName,
      '-i',
      '--network',
      'none',
      '--user',
      'postgres',
      '-e',
      'VERIFY_PG_USER',
      '--entrypoint',
      '/bin/sh',
      pgImage,
      '-c',
      verifyScript,
    ],
    {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...sanitizeEnv(), VERIFY_PG_USER: pgUser },
    },
  );
  const stdoutChunks = [];
  const stderrChunks = [];
  child.stdout.on('data', (chunk) => stdoutChunks.push(chunk));
  child.stderr.on('data', (chunk) => stderrChunks.push(chunk));
  let timedOut = false;
  const timeoutTimer = setTimeout(() => {
    timedOut = true;
    forceRemoveContainer(containerName);
    if (child.exitCode === null) child.kill('SIGKILL');
  }, timeoutMs);
  timeoutTimer.unref?.();
  const exitPromise = waitExit(child);

  let pipeError = null;
  try {
    await pipeline(
      createReadStream(filePath),
      createGunzip(),
      createByteLimitTransform(maxVerifySqlBytes),
      child.stdin,
    );
  } catch (error) {
    pipeError = error;
    if (!isBrokenPipeError(error) && child.exitCode === null) {
      forceRemoveContainer(containerName);
      child.kill('SIGTERM');
    }
  }
  const code = await exitPromise.catch((error) => {
    if (!pipeError) pipeError = error;
    return 1;
  });
  clearTimeout(timeoutTimer);

  if (timedOut) {
    throw new Error(
      `изолированное восстановление ${latest.name} превысило таймаут (${Math.round(timeoutMs / 1000)} с)`,
    );
  }
  const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();
  if (pipeError && !isBrokenPipeError(pipeError)) throw pipeError;
  if (code !== 0) {
    throw new Error(
      `изолированное восстановление ${latest.name} провалено (код ${code}): ${stderr || pipeError?.message || 'нет подробностей'}`,
    );
  }
  if (pipeError) throw pipeError;
  const count = parseMigrationCount(Buffer.concat(stdoutChunks).toString('utf8'));
  console.log(
    `prod-backup: изолированная проверка восстановления ОК (${latest.name}, ${size} байт, миграций: ${count})`,
  );
}

/** Возвращает образ работающего `nodus_postgres` (с pgvector) для проверки бэкапа. */
function resolveVerifyPgImage() {
  const res = spawnSync('docker', ['inspect', '--format', '{{.Config.Image}}', PG_CONTAINER], {
    encoding: 'utf8',
    timeout: 15_000,
    env: sanitizeEnv(),
  });
  const image = res.status === 0 ? res.stdout.trim() : '';
  return image && !image.startsWith('-') && !/\s/.test(image) ? image : FALLBACK_PG_IMAGE;
}
