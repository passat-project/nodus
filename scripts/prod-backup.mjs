#!/usr/bin/env node
// Резервное копирование прода и изолированная проверка восстановления (#472, #1221):
//   node scripts/prod-backup.mjs --mode daily [--prod-dir /srv/nodus] [--dest /mnt/nas/nodus] [--silo-dest /mnt/nas/nodus/silo] [--dry-run]
//   node scripts/prod-backup.mjs --mode pre-release [--prod-dir /srv/nodus]
//   node scripts/prod-backup.mjs --mode verify [--prod-dir /srv/nodus] [--dest /mnt/nas/nodus] [--dry-run] [--allow-unverified-hash]
//
// Потоковая запись (без maxBuffer в RAM), локальный реестр SHA-256 (0600),
// передача секретов строго через env (`-e PGPASSWORD`, `-e MC_HOST_local`),
// проверка восстановления в эфемерном изолированном контейнере `--network none --user postgres`.

import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';

import {
  assertSafeBucketName,
  assertSafePgIdentifier,
  buildSiloHostEnvUrl,
  createByteLimitTransform,
  formatBackupName,
  parseBackupFile,
  parseMigrationCount,
  planDailyRetention,
  planPreReleaseRetention,
  verifyChecksumRecord,
} from './lib/prod-backup.mjs';
import {
  fileSha256,
  readChecksums,
  safeUnlink,
  updateChecksums,
  waitExit,
} from './lib/prod-backup-io.mjs';
import { parseEnv } from './lib/prod-deploy.mjs';
import { sanitizeEnv } from './lib/prod-deploy-io.mjs';

const PG_CONTAINER = 'nodus_postgres';
const PG_IMAGE = 'postgres:18-alpine';
const SILO_IMAGE = 'pgsty/silo:RELEASE.2026-09-16T00-00-00Z';
const MIN_BACKUP_BYTES = 128;
const MAX_VERIFY_SQL_BYTES = 4 * 1024 * 1024 * 1024; // 4 ГиБ потолок распаковки SQL

const args = parseArgs(process.argv.slice(2));

main(args).catch((error) => {
  console.error(`prod-backup: ${error.message}`);
  process.exitCode = 1;
});

/** Точка входа: маршрутизирует режим daily / pre-release / verify. */
async function main({
  mode = 'daily',
  prodDir,
  dest,
  siloDest,
  dryRun = false,
  allowUnverifiedHash = false,
}) {
  const prod = resolve(String(prodDir ?? 'D:/NodusProd'));
  const envPath = join(prod, '.env');
  if (!existsSync(envPath)) fail(`нет ${envPath} — прод-каталог не подготовлен`);
  const env = parseEnv(readFileSync(envPath, 'utf8'));

  const pgUser = assertSafePgIdentifier(env.POSTGRES_USER, 'POSTGRES_USER');
  const pgDb = assertSafePgIdentifier(env.POSTGRES_DB, 'POSTGRES_DB');
  const pgPass = String(env.POSTGRES_PASSWORD ?? '');
  if (!pgPass) fail(`в ${envPath} не задан POSTGRES_PASSWORD`);

  const backupRoot = resolve(String(dest ?? join(prod, 'backup')));
  const checksumPath = join(prod, 'backup', '.checksums.json');

  if (mode === 'verify') {
    await verifyLatestBackup({
      backupRoot,
      checksumPath,
      pgUser,
      dryRun: dryRun === true,
      allowUnverified: allowUnverifiedHash === true,
    });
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

  mkdirSync(targetDir, { recursive: true, mode: 0o700 });
  const sha256 = await dumpPostgresStream({ pgUser, pgPass, pgDb, outPath });
  updateChecksums(checksumPath, { add: { [filename]: sha256 } });

  const files = readdirSync(targetDir);
  const plan = mode === 'daily' ? planDailyRetention(files) : planPreReleaseRetention(files);
  for (const stale of plan.remove) unlinkSync(join(targetDir, stale));
  if (plan.remove.length > 0) updateChecksums(checksumPath, { remove: plan.remove });

  console.log(
    `prod-backup: сохранён ${outPath} (sha256=${sha256.slice(0, 12)}…); ротация (${mode}): оставлено ${plan.keep.length}, удалено ${plan.remove.length}`,
  );

  if (siloDest) {
    mirrorSilo({ env, envPath, siloDest: resolve(String(siloDest)) });
  }
}

/** Потоковый сжатый дамп PostgreSQL без загрузки в RAM + расчёт SHA-256 на лету. */
async function dumpPostgresStream({ pgUser, pgPass, pgDb, outPath }) {
  const tmpPath = `${outPath}.tmp`;
  const child = spawn(
    'docker',
    ['exec', '-e', 'PGPASSWORD', PG_CONTAINER, 'pg_dump', '-U', pgUser, pgDb],
    { stdio: ['ignore', 'pipe', 'pipe'], env: { ...sanitizeEnv(), PGPASSWORD: pgPass } },
  );
  const stderrChunks = [];
  child.stderr.on('data', (chunk) => stderrChunks.push(chunk));
  const exitPromise = waitExit(child);

  const hash = createHash('sha256');
  const hasher = new PassThrough();
  hasher.on('data', (chunk) => hash.update(chunk));

  try {
    await pipeline(
      child.stdout,
      createGzip({ level: 6 }),
      hasher,
      createWriteStream(tmpPath, { mode: 0o600 }),
    );
    const code = await exitPromise;
    if (code !== 0) {
      fail(
        `pg_dump завершился с кодом ${code}: ${Buffer.concat(stderrChunks).toString('utf8').trim()}`,
      );
    }
    const size = statSync(tmpPath).size;
    if (size < MIN_BACKUP_BYTES) {
      fail(`дамп подозрительно мал (${size} байт) — сохранение отменено`);
    }
    try {
      chmodSync(tmpPath, 0o600);
    } catch {
      // Windows ACL наследуется от каталога бэкапов.
    }
    renameSync(tmpPath, outPath);
    return hash.digest('hex');
  } catch (error) {
    safeUnlink(tmpPath);
    throw error;
  }
}

/** Инкрементально зеркалирует бакет SILO с правами 0700/0600 и кредами через MC_HOST_local. */
function mirrorSilo({ env, envPath, siloDest }) {
  const bucket = assertSafeBucketName(env.STORAGE_BUCKET || 'nodus-files');
  const accessKey = String(env.STORAGE_ACCESS_KEY ?? '');
  const secretKey = String(env.STORAGE_SECRET_KEY ?? '');
  if (!accessKey || !secretKey) {
    fail(`для --silo-dest в ${envPath} должны быть заданы STORAGE_ACCESS_KEY и STORAGE_SECRET_KEY`);
  }
  mkdirSync(siloDest, { recursive: true, mode: 0o700 });
  try {
    chmodSync(siloDest, 0o700);
  } catch {
    // Windows ACL не поддерживает POSIX chmod.
  }
  const mcHostLocal = buildSiloHostEnvUrl(accessKey, secretKey);
  execFileSync(
    'docker',
    [
      'run',
      '--rm',
      '--network',
      'nodus_net',
      '-e',
      'MC_HOST_local',
      '-e',
      'STORAGE_BUCKET',
      '-v',
      `${siloDest}:/backup-silo`,
      '--entrypoint',
      '/bin/sh',
      SILO_IMAGE,
      '-c',
      'set -e; umask 077; mcli mirror --overwrite "local/$STORAGE_BUCKET" /backup-silo',
    ],
    {
      stdio: 'inherit',
      env: { ...sanitizeEnv(), MC_HOST_local: mcHostLocal, STORAGE_BUCKET: bucket },
    },
  );
  console.log(`prod-backup: зеркало SILO обновлено в ${siloDest}`);
}

/**
 * Изолированная потоковая проверка восстановления последнего дампа:
 * 1) сверяет SHA-256 с локальным доверенным реестром (защита от подмены на NAS);
 * 2) разворачивает SQL в эфемерном контейнере `postgres:18-alpine --network none --user postgres`
 *    без доступа к живой боевой БД и сети, с лимитом распаковки от gzip-бомбы;
 * 3) проверяет `SELECT count(*) FROM "_prisma_migrations"` > 0.
 */
async function verifyLatestBackup({ backupRoot, checksumPath, pgUser, dryRun, allowUnverified }) {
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
      `  кандидат: ${filePath} (${size} байт, sha256=${actualSha256.slice(0, 12)}…, реестр: ${check.reason})`,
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

  const child = spawn(
    'docker',
    [
      'run',
      '--rm',
      '-i',
      '--network',
      'none',
      '--user',
      'postgres',
      '-e',
      'VERIFY_PG_USER',
      '--entrypoint',
      '/bin/sh',
      PG_IMAGE,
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
  const exitPromise = waitExit(child);

  await pipeline(
    createReadStream(filePath),
    createGunzip(),
    createByteLimitTransform(MAX_VERIFY_SQL_BYTES),
    child.stdin,
  );
  const code = await exitPromise;
  if (code !== 0) {
    fail(
      `изолированное восстановление ${latest.name} провалено (код ${code}): ${Buffer.concat(stderrChunks).toString('utf8').trim()}`,
    );
  }
  const count = parseMigrationCount(Buffer.concat(stdoutChunks).toString('utf8'));
  console.log(
    `prod-backup: изолированная проверка восстановления ОК (${latest.name}, ${size} байт, миграций: ${count})`,
  );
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
