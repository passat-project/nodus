/**
 * Чистый парсер JSON-вывода `smartctl -j -a` для сборщика `scripts/prod-disks-health.mjs` (#1609).
 *
 * Отделён от системных вызовов (`execFileSync`/`fs`), чтобы держать каждый файл ≤ 300 строк (I5)
 * и тестировать граничные случаи вендоров S.M.A.R.T. без доступа к железу.
 */
import { basename } from 'node:path';

/** Базовые короткие имена типов накопителей для UI. */
export const KIND_LABEL_PREFIX = {
  nvme: 'NVMe',
  ssd: 'SSD',
  sas: 'SAS',
  hdd: 'HDD',
};

/** Безопасный шаблон пути блочного/символьного устройства Linux. */
export const SAFE_DEVICE_RE = /^\/dev\/[a-zA-Z0-9._/-]+$/;
/** Безопасный шаблон параметра `-d <type>` для smartctl. */
export const SAFE_TYPE_RE = /^[a-zA-Z0-9,+_-]+$/;

/** Приоритетный список ATA-атрибутов, где normalized `value` (0..100) = остаток ресурса NAND. */
const ATA_REMAINING_PRIMARY = [
  'SSD_Life_Left',
  'Media_Wearout_Indicator',
  'Wear_Leveling_Count',
  'Percent_Lifetime_Remain',
  'Remaining_Lifetime_Perc',
  'Percent_Life_Remaining',
];

/** Приоритетный список ATA-атрибутов, где raw-значение (0..100) = процент износа NAND. */
const ATA_USED_PRIMARY = [
  'Percentage_Used_Endurance',
  'Percent_Lifetime_Used',
  'Media_Wear_Indicator',
];

/** Приводит число к целому в заданных границах или возвращает `null`. */
function clampInt(value, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const rounded = Math.round(value);
  return Math.max(min, Math.min(max, rounded));
}

/**
 * Возвращает неотрицательное безопасное целое число (`<= Number.MAX_SAFE_INTEGER`) или `null`.
 * Защищает контракт Zod v4 `z.number().int()` от переполнения на 48-битных вендорских ATA raw.
 */
function toNonNegativeInt(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  const rounded = Math.round(value);
  return Number.isSafeInteger(rounded) ? rounded : null;
}

/** Возвращает первую непустую строку после `.trim()` среди кандидатов. */
function pickNonEmptyString(candidates, fallback) {
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    const trimmed = candidate.trim();
    if (trimmed.length > 0) return trimmed;
  }
  return fallback;
}

/**
 * Извлекает остаток ресурса SATA SSD (0..100%) из таблицы ATA S.M.A.R.T. атрибутов.
 * Сначала проверяет прямые атрибуты износа NAND в приоритетном порядке, затем атрибуты
 * «% использовано», и только последним фолбэком — `Available_Reservd_Space` (резерв блоков).
 */
function extractAtaSsdLifePercent(ataTable) {
  if (!Array.isArray(ataTable) || ataTable.length === 0) return null;

  const byName = new Map();
  for (const attr of ataTable) {
    if (
      attr &&
      typeof attr === 'object' &&
      typeof attr.name === 'string' &&
      !byName.has(attr.name)
    ) {
      byName.set(attr.name, attr);
    }
  }

  for (const name of ATA_REMAINING_PRIMARY) {
    const attr = byName.get(name);
    if (attr && typeof attr.value === 'number') {
      return clampInt(attr.value, 0, 100);
    }
  }

  for (const name of ATA_USED_PRIMARY) {
    const attr = byName.get(name);
    const rawVal = attr?.raw?.value;
    if (typeof rawVal === 'number') {
      return clampInt(100 - rawVal, 0, 100);
    }
  }

  // Фолбэк на запас резервных блоков — только если ни одного прямого датчика износа NAND нет.
  const spareAttr = byName.get('Available_Reservd_Space');
  if (spareAttr && typeof spareAttr.value === 'number') {
    return clampInt(spareAttr.value, 0, 100);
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
      const safePart = toNonNegativeInt(attr.raw.value);
      if (safePart === null) return null;
      total += safePart;
    }
  }
  return found ? toNonNegativeInt(total) : null;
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
  const base = basename(rawDevName).trim();
  const typeNorm = typeof devType === 'string' ? devType.trim() : '';
  if (typeNorm && typeNorm.includes(',')) {
    return `${base || 'disk'}-${typeNorm.replaceAll(/[^a-zA-Z0-9_-]/g, '')}`.slice(0, 64);
  }
  return (base || 'disk').slice(0, 64);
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
  const model = pickNonEmptyString(
    [raw.model_name, raw.scsi_model_name, raw.device?.info_name],
    device || 'disk',
  ).slice(0, 120);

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
