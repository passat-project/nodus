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
import { chmodSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Базовые короткие имена типов накопителей для UI. */
const KIND_LABEL_PREFIX = {
  nvme: 'NVMe',
  ssd: 'SSD',
  sas: 'SAS',
  hdd: 'HDD',
};

/** Безопасный шаблон пути блочного/символьного устройства Linux. */
const SAFE_DEVICE_RE = /^\/dev\/[a-zA-Z0-9._/-]+$/;
/** Безопасный шаблон параметра `-d <type>` для smartctl. */
const SAFE_TYPE_RE = /^[a-zA-Z0-9,+_-]+$/;

/** Приводит число к целому в заданных границах или возвращает `null`. */
function clampInt(value, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const rounded = Math.round(value);
  return Math.max(min, Math.min(max, rounded));
}

/** Возвращает неотрицательное целое число или `null`. */
function toNonNegativeInt(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return Math.round(value);
}

/** Извлекает остаток ресурса SATA SSD (0..100%) из таблицы ATA S.M.A.R.T. атрибутов. */
function extractAtaSsdLifePercent(ataTable) {
  if (!Array.isArray(ataTable) || ataTable.length === 0) return null;

  // Атрибуты, где normalized `value` (0..100) означает оставшийся ресурс (100 → 0).
  const remainingNames = new Set([
    'SSD_Life_Left',
    'Media_Wearout_Indicator',
    'Wear_Leveling_Count',
    'Percent_Lifetime_Remain',
    'Remaining_Lifetime_Perc',
    'Percent_Life_Remaining',
    'Available_Reservd_Space',
  ]);
  for (const attr of ataTable) {
    if (!attr || typeof attr !== 'object') continue;
    if (remainingNames.has(attr.name) && typeof attr.value === 'number') {
      return clampInt(attr.value, 0, 100);
    }
  }

  // Атрибуты, где raw-значение означает израсходованный ресурс в % (0 → 100).
  const usedNames = new Set([
    'Percentage_Used_Endurance',
    'Percent_Lifetime_Used',
    'Media_Wear_Indicator',
  ]);
  for (const attr of ataTable) {
    if (!attr || typeof attr !== 'object') continue;
    const rawVal = attr.raw?.value;
    if (usedNames.has(attr.name) && typeof rawVal === 'number') {
      return clampInt(100 - rawVal, 0, 100);
    }
  }

  return null;
}

/** Извлекает суммарный объём записанных данных SATA SSD в байтах из ATA S.M.A.R.T. */
function extractAtaDataWrittenBytes(ataTable) {
  if (!Array.isArray(ataTable) || ataTable.length === 0) return null;
  const gibNames = new Set([
    'Host_Writes_GiB',
    'Total_Writes_GiB',
    'Lifetime_Writes_GiB',
    'NAND_Writes_1GiB',
  ]);
  for (const attr of ataTable) {
    if (!attr || typeof attr !== 'object' || typeof attr.raw?.value !== 'number') continue;
    if (gibNames.has(attr.name)) {
      return toNonNegativeInt(attr.raw.value * 1024 ** 3);
    }
    if (attr.name === 'Host_Writes_32MiB') {
      return toNonNegativeInt(attr.raw.value * 32 * 1024 * 1024);
    }
    if (attr.name === 'Total_LBAs_Written' || attr.name === 'Logical_Sectors_Written') {
      return toNonNegativeInt(attr.raw.value * 512);
    }
  }
  return null;
}

/** Извлекает число переназначенных секторов/ошибок из ATA S.M.A.R.T. атрибутов. */
function extractAtaMediaErrors(ataTable) {
  if (!Array.isArray(ataTable)) return null;
  const errorNames = new Set([
    'Reallocated_Sector_Ct',
    'Current_Pending_Sector',
    'Offline_Uncorrectable',
  ]);
  let found = false;
  let total = 0;
  for (const attr of ataTable) {
    if (!attr || typeof attr !== 'object') continue;
    if (errorNames.has(attr.name) && typeof attr.raw?.value === 'number') {
      found = true;
      total += Math.max(0, Math.round(attr.raw.value));
    }
  }
  return found ? total : null;
}

/** Определяет тип физического накопителя (`nvme`, `ssd`, `sas`, `hdd`) по JSON smartctl. */
function detectDiskKind(raw, ataLifePercent) {
  const protocol = String(raw?.device?.protocol ?? '').toLowerCase();
  const devType = String(raw?.device?.type ?? '').toLowerCase();
  if (protocol === 'nvme' || devType === 'nvme') return 'nvme';
  if (protocol === 'scsi' || devType === 'scsi') return 'sas';
  if (raw?.rotation_rate === 0 || ataLifePercent !== null) return 'ssd';
  return 'hdd';
}

/** Формирует стабильный короткий идентификатор устройства (с учётом RAID-суффикса `-d`). */
function buildDeviceKey(rawDevName, devType) {
  const base = basename(rawDevName);
  const typeNorm = typeof devType === 'string' ? devType.trim() : '';
  if (typeNorm && typeNorm.includes(',')) {
    return `${base}-${typeNorm.replaceAll(/[^a-zA-Z0-9_-]/g, '')}`.slice(0, 64);
  }
  return base.slice(0, 64) || 'disk';
}

/**
 * Преобразует сырой JSON вывода `smartctl -j -a` в элемент контракта `StorageDiskHealthItem`.
 * Отсеивает устройства без S.M.A.R.T.-метрик (USB-флешки, виртуальные диски) и не
 * включает серийные номера в публичный JSON.
 */
export function parseSmartctlDevice(raw, fallbackDevice = 'disk', explicitType = '') {
  if (!raw || typeof raw !== 'object') return null;

  const rawDevName = typeof raw.device?.name === 'string' ? raw.device.name : fallbackDevice;
  const device = buildDeviceKey(rawDevName, explicitType || raw.device?.type);
  const model = String(raw.model_name || raw.scsi_model_name || raw.device?.info_name || device)
    .trim()
    .slice(0, 120);

  const nvmeLog = raw.nvme_smart_health_information_log;
  const ataTable = raw.ata_smart_attributes?.table;
  const ataLifePercent = extractAtaSsdLifePercent(ataTable);
  const kind = detectDiskKind(raw, ataLifePercent);

  let lifePercent = null;
  if (kind === 'nvme' && typeof nvmeLog?.percentage_used === 'number') {
    lifePercent = clampInt(100 - nvmeLog.percentage_used, 0, 100);
  } else if (typeof raw.scsi_percentage_used_endurance_indicator === 'number') {
    lifePercent = clampInt(100 - raw.scsi_percentage_used_endurance_indicator, 0, 100);
  } else if (kind === 'ssd') {
    lifePercent = ataLifePercent;
  }

  const capacityBytes = toNonNegativeInt(raw.user_capacity?.bytes ?? raw.nvme_total_capacity);
  const smartPassed =
    typeof raw.smart_status?.passed === 'boolean' ? raw.smart_status.passed : null;
  const temperatureC = clampInt(raw.temperature?.current ?? nvmeLog?.temperature, -50, 150);
  const powerOnHours = toNonNegativeInt(raw.power_on_time?.hours ?? nvmeLog?.power_on_hours);

  // По спецификации NVMe 1 data unit = 1 000 × 512 байт = 512 000 байт.
  const dataWrittenBytes =
    typeof nvmeLog?.data_units_written === 'number' && Number.isFinite(nvmeLog.data_units_written)
      ? toNonNegativeInt(nvmeLog.data_units_written * 512_000)
      : extractAtaDataWrittenBytes(ataTable);

  const availableSparePercent =
    typeof nvmeLog?.available_spare === 'number' ? clampInt(nvmeLog.available_spare, 0, 100) : null;

  const mediaErrors =
    kind === 'nvme' ? toNonNegativeInt(nvmeLog?.media_errors) : extractAtaMediaErrors(ataTable);

  // Устройства без единой S.M.A.R.T.-метрики (флешки, виртуальные диски) отбрасываем.
  const hasAnyHealthSignal =
    smartPassed !== null ||
    lifePercent !== null ||
    temperatureC !== null ||
    powerOnHours !== null ||
    dataWrittenBytes !== null;
  if (!hasAnyHealthSignal) return null;

  return {
    device,
    kind,
    label: KIND_LABEL_PREFIX[kind],
    model,
    capacityBytes,
    lifePercent,
    smartPassed,
    temperatureC,
    powerOnHours,
    dataWrittenBytes,
    availableSparePercent,
    mediaErrors,
  };
}

/**
 * Присваивает накопителям короткие уникальные имена (`NVMe`, или `NVMe 1`/`NVMe 2`, если дисков
 * одного типа больше одного).
 */
export function assignDiskLabels(disks) {
  const counts = new Map();
  for (const d of disks) {
    counts.set(d.kind, (counts.get(d.kind) ?? 0) + 1);
  }
  const seen = new Map();
  return disks.map((d) => {
    const totalOfKind = counts.get(d.kind) ?? 1;
    const prefix = KIND_LABEL_PREFIX[d.kind] ?? 'Disk';
    if (totalOfKind <= 1) return { ...d, label: prefix };
    const idx = (seen.get(d.kind) ?? 0) + 1;
    seen.set(d.kind, idx);
    return { ...d, label: `${prefix} ${idx}` };
  });
}

/** Парсит опциональный список доп-устройств `SMARTCTL_EXTRA_DEVICES` (например RAID-контроллеров). */
export function parseExtraDevicesEnv(rawEnv = '') {
  if (!rawEnv || typeof rawEnv !== 'string') return [];
  const entries = [];
  for (const part of rawEnv.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const colonIdx = trimmed.indexOf(':');
    const name = (colonIdx >= 0 ? trimmed.slice(0, colonIdx) : trimmed).trim();
    const type = (colonIdx >= 0 ? trimmed.slice(colonIdx + 1) : '').trim();
    if (!SAFE_DEVICE_RE.test(name)) continue;
    if (type && !SAFE_TYPE_RE.test(type)) continue;
    entries.push({ name, type });
  }
  return entries;
}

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

/** Сканирует все физические накопители Linux-хоста (плюс опциональные RAID) и собирает единый снимок. */
export function collectDisksHealth(
  now = new Date(),
  extraDevicesEnv = process.env.SMARTCTL_EXTRA_DEVICES,
) {
  const scan = runSmartctlJson(['--scan', '-j']);
  const scannedEntries = Array.isArray(scan?.devices) ? scan.devices : [];
  const extraEntries = parseExtraDevicesEnv(extraDevicesEnv);
  const entries = [...scannedEntries, ...extraEntries];

  const parsed = [];
  const seenScanKeys = new Set();
  const seenSerials = new Set();

  for (const entry of entries) {
    const devPath = typeof entry?.name === 'string' ? entry.name.trim() : '';
    const devType = typeof entry?.type === 'string' ? entry.type.trim() : '';
    if (!SAFE_DEVICE_RE.test(devPath)) continue;
    const scanKey = canonicalScanKey(devPath, devType);
    if (seenScanKeys.has(scanKey)) continue;
    seenScanKeys.add(scanKey);

    const args =
      devType && SAFE_TYPE_RE.test(devType)
        ? ['-j', '-a', '-d', devType, devPath]
        : ['-j', '-a', devPath];
    const raw = runSmartctlJson(args);
    if (!raw || typeof raw !== 'object') continue;

    // Дедупликация одного физического накопителя по серийному номеру (только в памяти, не в JSON).
    const serial = typeof raw.serial_number === 'string' ? raw.serial_number.trim() : '';
    if (serial) {
      if (seenSerials.has(serial)) continue;
      seenSerials.add(serial);
    }

    const item = parseSmartctlDevice(raw, devPath, devType);
    if (item) parsed.push(item);
    if (parsed.length >= 32) break;
  }

  return {
    collectedAt: now.toISOString(),
    disks: assignDiskLabels(parsed),
  };
}

/** Атомарно записывает JSON-снимок на диск с правами 0644 (доступно non-root контейнеру на чтение). */
function writeSnapshotAtomically(outPath, payload) {
  const dir = dirname(outPath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = `${outPath}.tmp-${process.pid}`;
  writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o644,
  });
  try {
    chmodSync(tmpPath, 0o644);
  } catch {
    // На Windows chmod не влияет на ACL — игнорируем.
  }
  renameSync(tmpPath, outPath);
}

/** Точка входа CLI при прямом запуске скрипта. */
function main() {
  const args = process.argv.slice(2);
  const outIdx = args.indexOf('--out');
  const outPath =
    (outIdx >= 0 ? args[outIdx + 1] : undefined) || process.env.STORAGE_DISKS_HEALTH_OUT;

  const snapshot = collectDisksHealth();
  if (outPath) {
    writeSnapshotAtomically(outPath, snapshot);
    process.stdout.write(`Wrote ${snapshot.disks.length} disk(s) health to ${outPath}\n`);
    return;
  }
  process.stdout.write(`${JSON.stringify(snapshot, null, 2)}\n`);
}

const isDirectRun =
  process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase();
if (isDirectRun) {
  main();
}
