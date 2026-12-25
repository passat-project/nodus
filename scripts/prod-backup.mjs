#!/usr/bin/env node
// Резервное копирование прода и изолированная проверка восстановления (#472, #1221, #1706 W17-24/25):
//   node scripts/prod-backup.mjs --mode daily [--prod-dir /srv/nodus] [--dest /mnt/nas/nodus] [--silo-dest /mnt/nas/nodus/silo] [--require-mount /mnt/nas] [--dry-run]
//   node scripts/prod-backup.mjs --mode pre-release [--prod-dir /srv/nodus]
//   node scripts/prod-backup.mjs --mode verify [--prod-dir /srv/nodus] [--dest /mnt/nas/nodus] [--dry-run] [--allow-unverified-hash]
//
// Эксклюзивная блокировка `.backup.lock`, проверка смонтированного NAS, атомарные `.tmp-<rand>`,
// потоковая запись (без maxBuffer в RAM), локальный реестр SHA-256 (0600),
// передача секретов строго через env (`-e PGPASSWORD`, `-e MC_HOST_local`),
// таймауты на все docker-операции, `--lock-wait-timeout=60000` в pg_dump и честный `status.json`.

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { acquireFileLock, writeFileAtomically } from './lib/fs-lock.mjs';
import {
  assertSafePgIdentifier,
  formatBackupName,
  planDailyRetention,
  planPreReleaseRetention,
  resolveGfsPolicy,
  resolvePreReleaseKeep,
} from './lib/prod-backup.mjs';
import {
  assertBackupMountReady,
  DEFAULT_SILO_MIRROR_TIMEOUT_MS,
  mirrorSilo,
  parseCliArgs,
  updateChecksums,
} from './lib/prod-backup-io.mjs';
import {
  dumpPostgresStream,
  resolveMaxVerifySqlBytes,
  SEARCH_EXCLUDED_TABLES,
  verifyLatestBackup,
} from './lib/prod-backup-pg.mjs';
import { parseEnv } from './lib/prod-deploy.mjs';

const args = parseCliArgs(process.argv.slice(2));

main(args).catch((error) => {
  console.error(`prod-backup: ${error.message}`);
  process.exitCode = 1;
});

/** Точка входа: маршрутизирует режим daily / pre-release / verify под эксклюзивным `.backup.lock`. */
async function main({
  mode = 'daily',
  prodDir,
  dest,
  siloDest,
  requireMount,
  allowRootFs = false,
  dryRun = false,
  allowUnverifiedHash = false,
  full = false,
  includeSearchData = false,
  keepDaily,
  keepWeekly,
  keepMonthly,
  keepPreRelease,
  maxVerifySqlGb,
}) {
  const prod = resolve(String(prodDir ?? 'D:/NodusProd'));
  const envPath = join(prod, '.env');
  if (!existsSync(envPath)) fail(`нет ${envPath} — прод-каталог не подготовлен`);
  const env = parseEnv(readFileSync(envPath, 'utf8'));
  const dumpFull = full === true || includeSearchData === true;
  const gfsPolicy = resolveGfsPolicy({ keepDaily, keepWeekly, keepMonthly }, env);
  const preReleaseKeep = resolvePreReleaseKeep({ keepPreRelease }, env);
  const maxVerifySqlBytes = resolveMaxVerifySqlBytes(maxVerifySqlGb, env);

  const pgUser = assertSafePgIdentifier(env.POSTGRES_USER, 'POSTGRES_USER');
  const pgDb = assertSafePgIdentifier(env.POSTGRES_DB, 'POSTGRES_DB');
  const pgPass = String(env.POSTGRES_PASSWORD ?? '');
  if (!pgPass) fail(`в ${envPath} не задан POSTGRES_PASSWORD`);

  const backupRoot = resolve(String(dest ?? join(prod, 'backup')));
  const resolvedSiloDest = siloDest ? resolve(String(siloDest)) : null;
  const checksumPath = join(prod, 'backup', '.checksums.json');
  const statusPath = join(prod, 'backup', 'status.json');
  const lockPath = join(prod, 'backup', '.backup.lock');

  if (mode !== 'daily' && mode !== 'pre-release' && mode !== 'verify') {
    fail(`неизвестный режим --mode «${mode}» (допустимо: daily, pre-release, verify)`);
  }

  const releaseLock =
    dryRun === true
      ? () => {}
      : acquireFileLock(lockPath, { staleMs: 3 * 60 * 60_000, label: 'бэкап prod-backup' });

  try {
    if (mode === 'verify') {
      try {
        await verifyLatestBackup({
          backupRoot,
          checksumPath,
          pgUser,
          dryRun: dryRun === true,
          allowUnverified: allowUnverifiedHash === true,
          maxVerifySqlBytes,
        });
        if (!dryRun) {
          updateBackupStatus(statusPath, {
            lastVerifyAt: new Date().toISOString(),
            lastVerifyOk: true,
          });
        }
      } catch (error) {
        if (!dryRun) {
          // Честная индикация провала verify в status.json (W17-25).
          updateBackupStatus(statusPath, { lastVerifyOk: false });
        }
        throw error;
      }
      return;
    }

    const targetDir = mode === 'daily' ? join(backupRoot, 'daily') : backupRoot;
    const prefix = mode === 'daily' ? 'pg' : 'pre';
    const filename = formatBackupName(prefix, new Date());
    const outPath = join(targetDir, filename);

    if (dryRun) {
      const modeLabel = dumpFull
        ? 'full (включая таблицы поиска и векторов)'
        : `lite (без данных ${SEARCH_EXCLUDED_TABLES.join(', ')}; OCR file_text_* сохранён)`;
      console.log(`prod-backup: dry-run (${mode}, ${modeLabel})`);
      console.log(`  цель БД: ${outPath}`);
      console.log(
        mode === 'daily'
          ? `  хранение GFS: daily=${gfsPolicy.daily}, weekly=${gfsPolicy.weekly}, monthly=${gfsPolicy.monthly}`
          : `  хранение pre-release: последние ${preReleaseKeep}`,
      );
      const existing = existsSync(targetDir) ? readdirSync(targetDir) : [];
      const plan =
        mode === 'daily'
          ? planDailyRetention([...existing, filename], gfsPolicy)
          : planPreReleaseRetention([...existing, filename], preReleaseKeep);
      console.log(`  останется файлов: ${plan.keep.length}, к удалению: ${plan.remove.length}`);
      if (plan.remove.length > 0) console.log(`  удалить: ${plan.remove.join(', ')}`);
      if (resolvedSiloDest) console.log(`  зеркало SILO: ${resolvedSiloDest}`);
      return;
    }

    try {
      // Защита от переполнения корневого диска `/` при отвале NAS (W17-24) — ДО mkdirSync!
      assertBackupMountReady({
        targetPaths: [targetDir, ...(resolvedSiloDest ? [resolvedSiloDest] : [])],
        requireMount: requireMount ? String(requireMount) : null,
        allowRootFs: allowRootFs === true,
      });

      mkdirSync(targetDir, { recursive: true, mode: 0o700 });
      const sha256 = await dumpPostgresStream({
        pgUser,
        pgPass,
        pgDb,
        outPath,
        includeSearchData: dumpFull,
      });
      updateChecksums(checksumPath, { add: { [filename]: sha256 } });
      const sizeBytes = statSync(outPath).size;

      const files = readdirSync(targetDir);
      const plan =
        mode === 'daily'
          ? planDailyRetention(files, gfsPolicy)
          : planPreReleaseRetention(files, preReleaseKeep);
      for (const stale of plan.remove) unlinkSync(join(targetDir, stale));
      if (plan.remove.length > 0) updateChecksums(checksumPath, { remove: plan.remove });

      const restoreNote = dumpFull
        ? ''
        : ' (lite-дамп: после restore выполните `docker exec nodus_api node dist/modules/search/cli/reindex.js`, затем векторы доберутся автоматически или через `embed-backfill.js`)';
      console.log(
        `prod-backup: сохранён ${outPath} [${dumpFull ? 'full' : 'lite'}] (sha256=${sha256.slice(0, 12)}…); ротация (${mode}): оставлено ${plan.keep.length}, удалено ${plan.remove.length}${restoreNote}`,
      );

      if (resolvedSiloDest) {
        mirrorSilo({
          env,
          envPath,
          siloDest: resolvedSiloDest,
          timeoutMs: DEFAULT_SILO_MIRROR_TIMEOUT_MS,
        });
      }

      // Пишем lastDailyOk: true строго ПОСЛЕ успешного дампа, ротации и зеркала SILO (W17-25).
      if (mode === 'daily') {
        updateBackupStatus(statusPath, {
          lastDailyAt: new Date().toISOString(),
          lastDailyOk: true,
          lastSizeBytes: sizeBytes,
        });
      }
    } catch (error) {
      if (mode === 'daily') {
        // Честная индикация провала daily-бэкапа (включая сбой mirrorSilo, W17-25).
        updateBackupStatus(statusPath, { lastDailyOk: false });
      }
      throw error;
    }
  } finally {
    releaseLock();
  }
}

/** Атомарно обновляет лёгкий `backup/status.json` для вкладки «Хранилище» (#1238, W17-24, W17-25). */
function updateBackupStatus(statusPath, patch) {
  try {
    mkdirSync(dirname(statusPath), { recursive: true, mode: 0o700 });
    let current = {
      lastDailyAt: null,
      lastDailyOk: false,
      lastVerifyAt: null,
      lastVerifyOk: false,
      lastSizeBytes: null,
    };
    if (existsSync(statusPath)) {
      current = { ...current, ...JSON.parse(readFileSync(statusPath, 'utf8')) };
    }
    const next = { ...current, ...patch };
    writeFileAtomically(statusPath, `${JSON.stringify(next, null, 2)}\n`, 0o644);
  } catch {
    // Сбой записи метаданных статуса не должен ломать сам бэкап.
  }
}

function fail(message) {
  throw new Error(message);
}
