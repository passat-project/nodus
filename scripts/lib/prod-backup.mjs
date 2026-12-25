// Чистые функции резервного копирования прода (#472, #1221):
// именование архивов PostgreSQL, GFS-ротация (7 дневных + 4 недельных + 3 месячных),
// ротация предрелизных дампов (последние 5), валидация идентификаторов,
// сверка контрольных сумм SHA-256 и лимит распаковки от gzip-бомбы.

import { Transform } from 'node:stream';

/** Политика ротации GFS по умолчанию: 7 дней + 4 воскресенья + 3 первых числа месяца. */
export const DEFAULT_GFS_POLICY = Object.freeze({
  daily: 7,
  weekly: 4,
  monthly: 3,
});

/** Сколько предрелизных дампов (`pre-…`) хранить по умолчанию. */
export const DEFAULT_PRE_RELEASE_KEEP = 5;

// Поддерживаем новый формат с секундами (YYYYMMDD-HHMMSS, W17-24) и старый (YYYYMMDD-HHMM) для обратной совместимости ротации.
const BACKUP_FILE_RE = /^(pg|pre)-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})?\.sql\.gz$/;
const SAFE_IDENT_RE = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,62}$/;
const SAFE_BUCKET_RE = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;

/** Форматирует имя дампа по UTC-дате с секундами: `pg-YYYYMMDD-HHMMSS.sql.gz` или `pre-…` (W17-24). */
export function formatBackupName(prefix, date = new Date()) {
  if (prefix !== 'pg' && prefix !== 'pre') {
    throw new Error(`неизвестный префикс бэкапа «${prefix}» (ожидается pg или pre)`);
  }
  const pad = (value) => String(value).padStart(2, '0');
  const stamp = [
    date.getUTCFullYear(),
    pad(date.getUTCMonth() + 1),
    pad(date.getUTCDate()),
    '-',
    pad(date.getUTCHours()),
    pad(date.getUTCMinutes()),
    pad(date.getUTCSeconds()),
  ].join('');
  return `${prefix}-${stamp}.sql.gz`;
}

/** Разбирает имя файла дампа (`HHMM` или `HHMMSS`); для посторонних файлов возвращает null. */
export function parseBackupFile(filename) {
  const match = BACKUP_FILE_RE.exec(String(filename ?? ''));
  if (!match) return null;
  const [, prefix, year, month, day, hour, minute, second = '00'] = match;
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  const h = Number(hour);
  const min = Number(minute);
  const sec = Number(second);
  const date = new Date(Date.UTC(y, m - 1, d, h, min, sec));
  if (
    date.getUTCFullYear() !== y ||
    date.getUTCMonth() !== m - 1 ||
    date.getUTCDate() !== d ||
    date.getUTCHours() !== h ||
    date.getUTCMinutes() !== min ||
    date.getUTCSeconds() !== sec
  ) {
    return null;
  }
  return {
    name: filename,
    prefix,
    date,
    dayKey: `${year}-${month}-${day}`,
    monthKey: `${year}-${month}`,
    isSunday: date.getUTCDay() === 0,
    isMonthStart: d === 1,
  };
}

/** Определяет, указывает ли путь на типовой Linux-каталог внешнего монтирования NAS (`/mnt/<name>` или `/media/<name>`). */
export function detectLinuxMountRoot(targetPath) {
  const match = /^(\/(?:mnt|media)\/[^/]+)(?:\/|$)/.exec(String(targetPath ?? ''));
  return match ? match[1] : null;
}

/**
 * GFS-ротация ежедневных дампов `pg-*.sql.gz`:
 * - сохраняет последние `daily` уникальных дней (самый свежий файл дня);
 * - дополнительно последние `weekly` воскресений;
 * - дополнительно последние `monthly` копий 1-го числа месяца;
 * - посторонние файлы не трогает; никогда не удаляет единственный свежий дамп.
 */
export function planDailyRetention(filenames, policy = DEFAULT_GFS_POLICY) {
  const parsed = filenames
    .map(parseBackupFile)
    .filter((entry) => entry && entry.prefix === 'pg')
    .sort((a, b) => b.date.getTime() - a.date.getTime() || b.name.localeCompare(a.name));

  const keepSet = new Set();
  const seenDays = new Set();
  const seenSundays = new Set();
  const seenMonths = new Set();

  for (const entry of parsed) {
    if (seenDays.size < policy.daily && !seenDays.has(entry.dayKey)) {
      seenDays.add(entry.dayKey);
      keepSet.add(entry.name);
    }
    if (entry.isSunday && seenSundays.size < policy.weekly && !seenSundays.has(entry.dayKey)) {
      seenSundays.add(entry.dayKey);
      keepSet.add(entry.name);
    }
    if (entry.isMonthStart && seenMonths.size < policy.monthly && !seenMonths.has(entry.monthKey)) {
      seenMonths.add(entry.monthKey);
      keepSet.add(entry.name);
    }
  }

  // Страховка: если политика обнулена или дата не совпала, самый свежий дамп живёт всегда.
  if (parsed.length > 0 && keepSet.size === 0) keepSet.add(parsed[0].name);

  return {
    keep: parsed.filter((entry) => keepSet.has(entry.name)).map((entry) => entry.name),
    remove: parsed.filter((entry) => !keepSet.has(entry.name)).map((entry) => entry.name),
  };
}

/** Ротация предрелизных дампов `pre-*.sql.gz`: оставить последние `keepCount`. */
export function planPreReleaseRetention(filenames, keepCount = DEFAULT_PRE_RELEASE_KEEP) {
  const limit = Math.max(1, Number(keepCount) || DEFAULT_PRE_RELEASE_KEEP);
  const parsed = filenames
    .map(parseBackupFile)
    .filter((entry) => entry && entry.prefix === 'pre')
    .sort((a, b) => b.date.getTime() - a.date.getTime() || b.name.localeCompare(a.name));

  return {
    keep: parsed.slice(0, limit).map((entry) => entry.name),
    remove: parsed.slice(limit).map((entry) => entry.name),
  };
}

/** Проверка безопасного имени БД/пользователя PostgreSQL (без SQL/shell-символов). */
export function assertSafePgIdentifier(value, label) {
  if (!SAFE_IDENT_RE.test(String(value ?? ''))) {
    throw new Error(`${label} «${value ?? ''}» содержит недопустимые символы`);
  }
  return String(value);
}

/** Проверка безопасного имени S3-бакета SILO. */
export function assertSafeBucketName(value) {
  if (!SAFE_BUCKET_RE.test(String(value ?? ''))) {
    throw new Error(`STORAGE_BUCKET «${value ?? ''}» не соответствует правилам имени S3-бакета`);
  }
  return String(value);
}

/**
 * Собирает значение `MC_HOST_local` для mcli (креды уходят через env, а не в argv).
 * Спецсимволы ключа/секрета URL-кодируются, чтобы не ломать синтаксис URL.
 */
export function buildSiloHostEnvUrl(accessKey, secretKey, hostPort = 'nodus-minio:9000') {
  if (!accessKey || !secretKey) {
    throw new Error('требуются непустые STORAGE_ACCESS_KEY и STORAGE_SECRET_KEY');
  }
  return `http://${encodeURIComponent(accessKey)}:${encodeURIComponent(secretKey)}@${hostPort}`;
}

/** Сверка SHA-256 архива с локальным доверенным реестром перед исполнением SQL. */
export function verifyChecksumRecord({
  filename,
  actualSha256,
  registry,
  allowUnverified = false,
}) {
  const expected = registry?.[filename];
  if (!expected) {
    if (allowUnverified) return { verified: false, reason: 'unregistered' };
    throw new Error(
      `дамп «${filename}» отсутствует в локальном реестре SHA-256 — проверка отклонена (для аварийной проверки внешнего архива передайте --allow-unverified-hash)`,
    );
  }
  if (!SHA256_HEX_RE.test(expected) || expected !== actualSha256) {
    throw new Error(
      `несовпадение SHA-256 дампа «${filename}» (файл мог быть подменён в хранилище бэкапов) — проверка остановлена`,
    );
  }
  return { verified: true, reason: 'ok' };
}

/** Разбирает целое положительное число миграций из вывода `psql -t -A`. */
export function parseMigrationCount(rawOutput) {
  const cleaned = String(rawOutput ?? '').trim();
  if (!/^\d+$/.test(cleaned)) {
    throw new Error(`неожиданный вывод подсчёта миграций: «${cleaned || 'пусто'}»`);
  }
  const count = Number(cleaned);
  if (count <= 0) {
    throw new Error(
      `восстановленная БД не содержит применённых миграций (_prisma_migrations=${count})`,
    );
  }
  return count;
}

/** Разбирает неотрицательное целое число с безопасным дефолтом (для политик хранения, #1864). */
function parseNonNegInt(raw, fallback) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) return fallback;
  return Math.trunc(num);
}

/** Вычисляет политику GFS-ротации из CLI-флагов и env (дефолт 7/4/3 для NAS, #1864). */
export function resolveGfsPolicy(args = {}, env = process.env) {
  return {
    daily: parseNonNegInt(args.keepDaily ?? env.NODUS_BACKUP_KEEP_DAILY, DEFAULT_GFS_POLICY.daily),
    weekly: parseNonNegInt(
      args.keepWeekly ?? env.NODUS_BACKUP_KEEP_WEEKLY,
      DEFAULT_GFS_POLICY.weekly,
    ),
    monthly: parseNonNegInt(
      args.keepMonthly ?? env.NODUS_BACKUP_KEEP_MONTHLY,
      DEFAULT_GFS_POLICY.monthly,
    ),
  };
}

/** Вычисляет число хранимых предрелизных дампов `pre-*` (дефолт 5, #1864). */
export function resolvePreReleaseKeep(args = {}, env = process.env) {
  return Math.max(
    1,
    parseNonNegInt(
      args.keepPreRelease ?? env.NODUS_BACKUP_KEEP_PRE_RELEASE,
      DEFAULT_PRE_RELEASE_KEEP,
    ),
  );
}

/** Потоковый ограничитель распакованного объёма (защита от gzip-бомбы при verify, #1864). */
export function createByteLimitTransform(maxBytes) {
  let seen = 0;
  return new Transform({
    transform(chunk, _encoding, callback) {
      seen += chunk.length;
      if (seen > maxBytes) {
        callback(
          new Error(
            `превышен лимит распаковки SQL-дампа (прочитано ${seen} байт > лимит ${maxBytes} байт; при необходимости увеличьте --max-verify-sql-gb / NODUS_BACKUP_MAX_VERIFY_SQL_GB)`,
          ),
        );
        return;
      }
      callback(null, chunk);
    },
  });
}
