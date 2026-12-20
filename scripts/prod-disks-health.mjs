#!/usr/bin/env node
/**
 * Сборщик состояния физических накопителей Linux-хоста Nodus (S.M.A.R.T.) (#1609).
 *
 * Запускается системным таймером на хосте (от root / с правами на smartctl) и
 * атомарно записывает read-only JSON-снимок (`disks-health.json`), который
 * контейнер `nodus_api` читает без привилегий и без доступа к `/dev/*`.
 *
 * Использование:
 *   node scripts/prod-disks-health.mjs --out /srv/nodus/status/disks-health.json
 *
 * Дополнительные устройства (например, за аппаратным RAID-контроллером):
 *   SMARTCTL_EXTRA_DEVICES="/dev/bus/0:megaraid,0;/dev/bus/0:megaraid,1"
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  fchmodSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  assignDiskLabels,
  parseExtraDevicesEnv,
  parseSmartctlDevice,
  SAFE_DEVICE_RE,
  SAFE_TYPE_RE,
} from './lib/disks-health-parser.mjs';

export { assignDiskLabels, parseExtraDevicesEnv, parseSmartctlDevice };

/** Нормализует путь NVMe-раздела/namespace (`/dev/nvme0n1` → `/dev/nvme0`) для дедупликации. */
function canonicalScanKey(devPath, devType) {
  const nvmeMatch = /^(\/dev\/nvme\d+)n\d+$/i.exec(devPath);
  const normalizedPath = nvmeMatch ? nvmeMatch[1] : devPath;
  return `${normalizedPath}|${devType}`;
}

/** Выполняет `smartctl` без shell и возвращает распарсенный JSON даже при ненулевой битовой маске SMART. */
function runSmartctlJson(args) {
  try {
    const out = execFileSync('smartctl', args, {
      encoding: 'utf8',
      timeout: 15_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return JSON.parse(out);
  } catch (err) {
    const stdout = typeof err?.stdout === 'string' ? err.stdout : '';
    if (stdout.trim().startsWith('{')) {
      try {
        return JSON.parse(stdout);
      } catch {
        return null;
      }
    }
    return null;
  }
}

/**
 * Сканирует все физические накопители Linux-хоста (плюс опциональные RAID) и собирает снимок.
 * При полном сбое `smartctl` (бинарник недоступен/таймаут или все опросы устройств упали)
 * бросает ошибку, чтобы не затирать последний валидный снимок пустым списком и сигнализировать systemd.
 */
export function collectDisksHealth(
  now = new Date(),
  extraDevicesEnv = process.env.SMARTCTL_EXTRA_DEVICES,
  runner = runSmartctlJson,
) {
  // Используем --scan-open (W17-22): на Linux обычный --scan возвращает type='scsi' для SATA-дисков
  // /dev/sdX, а передача `-d scsi` ломает SAT-трансляцию. При отказе --scan-open падаем на --scan.
  const scan = runner(['--scan-open', '-j']) ?? runner(['--scan', '-j']);
  const scannedEntries = Array.isArray(scan?.devices) ? scan.devices : [];
  const extraEntries = parseExtraDevicesEnv(extraDevicesEnv);
  if (scan === null && extraEntries.length === 0) {
    throw new Error('smartctl --scan-open -j failed and no SMARTCTL_EXTRA_DEVICES configured');
  }

  const entries = [...scannedEntries, ...extraEntries];
  const parsed = [];
  const seenScanKeys = new Set();
  const seenSerials = new Set();
  let attempted = 0;

  for (const entry of entries) {
    const devPath = typeof entry?.name === 'string' ? entry.name.trim() : '';
    const rawType = typeof entry?.type === 'string' ? entry.type.trim() : '';
    if (!SAFE_DEVICE_RE.test(devPath)) continue;
    // Для блочных дисков /dev/sd* не навязываем `-d scsi` из --scan: даём smartctl автоопределить SAT/SCSI (W17-22).
    const devType =
      rawType.toLowerCase() === 'scsi' && /^\/dev\/sd[a-z]+$/i.test(devPath) ? '' : rawType;
    const scanKey = canonicalScanKey(devPath, devType);
    if (seenScanKeys.has(scanKey)) continue;
    seenScanKeys.add(scanKey);

    attempted += 1;
    const args =
      devType && SAFE_TYPE_RE.test(devType)
        ? ['-j', '-a', '-d', devType, devPath]
        : ['-j', '-a', devPath];
    const raw = runner(args);
    if (!raw || typeof raw !== 'object') continue;

    // Дедупликация одного физического накопителя по серийному номеру (только в памяти, не в JSON).
    const serial = typeof raw.serial_number === 'string' ? raw.serial_number.trim() : '';
    if (serial && seenSerials.has(serial)) continue;

    const item = parseSmartctlDevice(raw, devPath, devType);
    if (item) {
      // Фиксируем serial строго ПОСЛЕ успешного парсинга (W17-22): неудачный опрос не блокирует SMARTCTL_EXTRA_DEVICES.
      if (serial) seenSerials.add(serial);
      parsed.push(item);
    }
    if (parsed.length >= 32) break;
  }

  if (attempted > 0 && parsed.length === 0) {
    throw new Error(`smartctl returned no readable S.M.A.R.T. metrics for ${attempted} device(s)`);
  }

  return {
    collectedAt: now.toISOString(),
    disks: assignDiskLabels(parsed),
  };
}

/**
 * Атомарно и безопасно записывает JSON-снимок на диск с правами 0644 (доступно non-root контейнеру на чтение):
 * криптостойкое имя временного файла + `O_CREAT | O_EXCL | O_NOFOLLOW` + `fchmodSync` по дескриптору
 * и обязательная уборка временного файла при сбое (защита от symlink-атак и сирот при ENOSPC).
 */
export function writeSnapshotAtomically(outPath, payload) {
  const dir = dirname(outPath);
  mkdirSync(dir, { recursive: true });
  const suffix = randomBytes(8).toString('hex');
  const tmpPath = `${outPath}.tmp-${suffix}`;
  const openFlags =
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);

  let fd = null;
  let renamed = false;
  try {
    fd = openSync(tmpPath, openFlags, 0o644);
    writeFileSync(fd, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    try {
      fchmodSync(fd, 0o644);
    } catch {
      // На Windows fchmod не влияет на ACL — игнорируем.
    }
    closeSync(fd);
    fd = null;
    renameSync(tmpPath, outPath);
    renamed = true;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Игнорируем ошибку закрытия дескриптора при откате.
      }
    }
    if (!renamed) {
      try {
        rmSync(tmpPath, { force: true });
      } catch {
        // Игнорируем ошибку удаления временного файла при откате.
      }
    }
  }
}

/** Точка входа CLI при прямом запуске скрипта. */
function main() {
  const args = process.argv.slice(2);
  const outIdx = args.indexOf('--out');
  const outPath =
    (outIdx >= 0 ? args[outIdx + 1] : undefined) || process.env.STORAGE_DISKS_HEALTH_OUT;

  try {
    const snapshot = collectDisksHealth();
    if (outPath) {
      writeSnapshotAtomically(outPath, snapshot);
      process.stdout.write(`Wrote ${snapshot.disks.length} disk(s) health to ${outPath}\n`);
      return;
    }
    process.stdout.write(`${JSON.stringify(snapshot, null, 2)}\n`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`prod-disks-health error: ${message}\n`);
    process.exitCode = 1;
  }
}

const isDirectRun =
  process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase();
if (isDirectRun) {
  main();
}
