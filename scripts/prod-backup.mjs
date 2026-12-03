#!/usr/bin/env node
// Резервное копирование прода и проверка восстановления (#472, #1221):
//   node scripts/prod-backup.mjs --mode daily [--prod-dir /srv/nodus] [--dest /mnt/nas/nodus] [--silo-dest /mnt/nas/nodus/silo] [--dry-run]
//   node scripts/prod-backup.mjs --mode pre-release [--prod-dir /srv/nodus]
//   node scripts/prod-backup.mjs --mode verify [--prod-dir /srv/nodus] [--dest /mnt/nas/nodus]
//
// Секреты читаются из `<prodDir>/.env` и передаются в контейнеры только через
// переменные окружения (`docker exec -e`), а не в командной строке. Архивы
// пишутся атомарно (`.tmp` → rename) с правами 0600.

import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

import {
  assertSafeBucketName,
  assertSafePgIdentifier,
  formatBackupName,
  parseBackupFile,
  planDailyRetention,
  planPreReleaseRetention,
} from './lib/prod-backup.mjs';
import { parseEnv } from './lib/prod-deploy.mjs';
import { sanitizeEnv } from './lib/prod-deploy-io.mjs';

const PG_CONTAINER = 'nodus_postgres';
const SILO_IMAGE = 'pgsty/silo:RELEASE.2026-09-16T00-00-00Z';
const VERIFY_DB = 'nodus_backup_verify';
const MIN_BACKUP_BYTES = 128;

const args = parseArgs(process.argv.slice(2));

try {
  main(args);
} catch (error) {
  console.error(`prod-backup: ${error.message}`);
  process.exitCode = 1;
}

/** Точка входа: маршрутизирует режим daily / pre-release / verify. */
function main({ mode = 'daily', prodDir, dest, siloDest, dryRun = false }) {
  const prod = resolve(String(prodDir ?? 'D:/NodusProd'));
  const envPath = join(prod, '.env');
  if (!existsSync(envPath)) fail(`нет ${envPath} — прод-каталог не подготовлен`);
  const env = parseEnv(readFileSync(envPath, 'utf8'));

  const pgUser = assertSafePgIdentifier(env.POSTGRES_USER, 'POSTGRES_USER');
  const pgDb = assertSafePgIdentifier(env.POSTGRES_DB, 'POSTGRES_DB');
  const pgPass = String(env.POSTGRES_PASSWORD ?? '');
  if (!pgPass) fail(`в ${envPath} не задан POSTGRES_PASSWORD`);

  const backupRoot = resolve(String(dest ?? join(prod, 'backup')));

  if (mode === 'verify') {
    verifyLatestBackup({ backupRoot, pgUser, pgPass });
    return;
  }
  if (mode !== 'daily' && mode !== 'pre-release') {
    fail(`неизвестный режим --mode «${mode}» (допустимо: daily, pre-release, verify)`);
  }

  const targetDir = mode === 'daily' ? join(backupRoot, 'daily') : backupRoot;
  const prefix = mode === 'daily' ? 'pg' : 'pre';
  const filename = formatBackupName(prefix, new Date());
  const outPath = join(targetDir, filename);

  if (dryRun) {
    console.log(`prod-backup: dry-run (${mode})`);
    console.log(`  цель БД: ${outPath}`);
    const existing = existsSync(targetDir) ? readdirSync(targetDir) : [];
    const plan =
      mode === 'daily'
        ? planDailyRetention([...existing, filename])
        : planPreReleaseRetention([...existing, filename]);
    console.log(`  останется файлов: ${plan.keep.length}, к удалению: ${plan.remove.length}`);
    if (plan.remove.length > 0) console.log(`  удалить: ${plan.remove.join(', ')}`);
    if (siloDest) console.log(`  зеркало SILO: ${resolve(String(siloDest))}`);
    return;
  }

  mkdirSync(targetDir, { recursive: true });
  dumpPostgres({ pgUser, pgPass, pgDb, outPath });

  const files = readdirSync(targetDir);
  const plan = mode === 'daily' ? planDailyRetention(files) : planPreReleaseRetention(files);
  for (const stale of plan.remove) unlinkSync(join(targetDir, stale));
  console.log(
    `prod-backup: сохранён ${outPath}; ротация (${mode}): оставлено ${plan.keep.length}, удалено ${plan.remove.length}`,
  );

  if (siloDest) {
    mirrorSilo({ env, envPath, siloDest: resolve(String(siloDest)) });
  }
}

/** Снимает сжатый дамп PostgreSQL через `docker exec` с атомарной записью 0600. */
function dumpPostgres({ pgUser, pgPass, pgDb, outPath }) {
  // Флаг `-e PGPASSWORD` без значения берёт секрет из env процесса — пароль не
  // попадает в аргументы командной строки (`ps aux`).
  const result = spawnSync(
    'docker',
    ['exec', '-e', 'PGPASSWORD', PG_CONTAINER, 'pg_dump', '-U', pgUser, pgDb],
    {
      encoding: 'buffer',
      maxBuffer: 512 * 1024 * 1024,
      env: { ...sanitizeEnv(), PGPASSWORD: pgPass },
    },
  );
  if (result.error) fail(`ошибка запуска docker exec pg_dump: ${result.error.message}`);
  if (result.status !== 0) {
    fail(`pg_dump завершился с кодом ${result.status}: ${String(result.stderr ?? '').trim()}`);
  }
  const compressed = gzipSync(result.stdout, { level: 6 });
  if (compressed.byteLength < MIN_BACKUP_BYTES) {
    fail(`дамп подозрительно мал (${compressed.byteLength} байт) — сохранение отменено`);
  }
  const tmpPath = `${outPath}.tmp`;
  writeFileSync(tmpPath, compressed, { mode: 0o600 });
  try {
    chmodSync(tmpPath, 0o600);
  } catch {
    // Windows ACL наследуется от каталога прод-бэкапов.
  }
  renameSync(tmpPath, outPath);
}

/** Инкрементально зеркалирует бакет SILO в локальный/смонтированный каталог NAS. */
function mirrorSilo({ env, envPath, siloDest }) {
  const bucket = assertSafeBucketName(env.STORAGE_BUCKET || 'nodus-files');
  const accessKey = String(env.STORAGE_ACCESS_KEY ?? '');
  const secretKey = String(env.STORAGE_SECRET_KEY ?? '');
  if (!accessKey || !secretKey) {
    fail(`для --silo-dest в ${envPath} должны быть заданы STORAGE_ACCESS_KEY и STORAGE_SECRET_KEY`);
  }
  mkdirSync(siloDest, { recursive: true });
  execFileSync(
    'docker',
    [
      'run',
      '--rm',
      '--network',
      'nodus_net',
      '-e',
      'STORAGE_ACCESS_KEY',
      '-e',
      'STORAGE_SECRET_KEY',
      '-e',
      'STORAGE_BUCKET',
      '-v',
      `${siloDest}:/backup-silo`,
      '--entrypoint',
      '/bin/sh',
      SILO_IMAGE,
      '-c',
      'set -e; mcli alias set local http://nodus-minio:9000 "$STORAGE_ACCESS_KEY" "$STORAGE_SECRET_KEY" >/dev/null; mcli mirror --overwrite "local/$STORAGE_BUCKET" /backup-silo',
    ],
    {
      stdio: 'inherit',
      env: {
        ...sanitizeEnv(),
        STORAGE_ACCESS_KEY: accessKey,
        STORAGE_SECRET_KEY: secretKey,
        STORAGE_BUCKET: bucket,
      },
    },
  );
  console.log(`prod-backup: зеркало SILO обновлено в ${siloDest}`);
}

/** Проверяет целостность последнего дампа и тестово восстанавливает во временную БД. */
function verifyLatestBackup({ backupRoot, pgUser, pgPass }) {
  const dailyDir = join(backupRoot, 'daily');
  const searchDir = existsSync(dailyDir) ? dailyDir : backupRoot;
  if (!existsSync(searchDir)) fail(`каталог бэкапов ${searchDir} не существует`);

  const latest = readdirSync(searchDir)
    .map(parseBackupFile)
    .filter(Boolean)
    .sort((a, b) => b.date.getTime() - a.date.getTime())[0];
  if (!latest) fail(`в ${searchDir} нет файлов бэкапа (*.sql.gz)`);

  const filePath = join(searchDir, latest.name);
  const size = statSync(filePath).size;
  if (size < MIN_BACKUP_BYTES) fail(`файл ${filePath} слишком мал (${size} байт)`);
  const sql = gunzipSync(readFileSync(filePath));

  const psql = (db, sqlCommand, input) =>
    execFileSync(
      'docker',
      [
        'exec',
        ...(input ? ['-i'] : []),
        '-e',
        'PGPASSWORD',
        PG_CONTAINER,
        'psql',
        '-v',
        'ON_ERROR_STOP=1',
        '-U',
        pgUser,
        '-d',
        db,
        ...(sqlCommand ? ['-c', sqlCommand] : []),
      ],
      {
        input,
        encoding: 'utf8',
        maxBuffer: 512 * 1024 * 1024,
        env: { ...sanitizeEnv(), PGPASSWORD: pgPass },
      },
    );

  try {
    psql('postgres', `DROP DATABASE IF EXISTS "${VERIFY_DB}" WITH (FORCE);`);
    psql('postgres', `CREATE DATABASE "${VERIFY_DB}" OWNER "${pgUser}";`);
    psql(VERIFY_DB, null, sql);
    const migrations = psql(VERIFY_DB, 'SELECT count(*) FROM "_prisma_migrations";').trim();
    console.log(`prod-backup: проверка восстановления ОК (${latest.name}, ${size} байт)`);
    console.log(`  таблица _prisma_migrations: ${migrations.split('\n').pop()?.trim()}`);
  } finally {
    try {
      psql('postgres', `DROP DATABASE IF EXISTS "${VERIFY_DB}" WITH (FORCE);`);
    } catch {
      // Лучшее усилие при очистке временной БД.
    }
  }
}

/** Разбор CLI-флагов вида `--key value` и булевых `--flag`. */
function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i]?.replace(/^--/, '')?.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (!key) continue;
    if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) {
      out[key] = true;
    } else {
      out[key] = argv[i + 1];
      i += 1;
    }
  }
  return out;
}

function fail(message) {
  throw new Error(message);
}
