// Чистые функции резервного копирования прода (#472, #1221):
// именование архивов PostgreSQL, GFS-ротация (7 дневных + 4 недельных + 3 месячных),
// ротация предрелизных дампов (последние 5) и строгая валидация идентификаторов.
// Без fs и процессов — для детерминированных юнит-тестов.

/** Политика ротации GFS по умолчанию: 7 дней + 4 воскресенья + 3 первых числа месяца. */
export const DEFAULT_GFS_POLICY = Object.freeze({
  daily: 7,
  weekly: 4,
  monthly: 3,
});

/** Сколько предрелизных дампов (`pre-…`) хранить по умолчанию. */
export const DEFAULT_PRE_RELEASE_KEEP = 5;

const BACKUP_FILE_RE = /^(pg|pre)-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})\.sql\.gz$/;
const SAFE_IDENT_RE = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,62}$/;
const SAFE_BUCKET_RE = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;

/** Форматирует имя дампа по UTC-дате: `pg-YYYYMMDD-HHMM.sql.gz` или `pre-…`. */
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
  ].join('');
  return `${prefix}-${stamp}.sql.gz`;
}

/** Разбирает имя файла дампа; для посторонних файлов возвращает null. */
export function parseBackupFile(filename) {
  const match = BACKUP_FILE_RE.exec(String(filename ?? ''));
  if (!match) return null;
  const [, prefix, year, month, day, hour, minute] = match;
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  const h = Number(hour);
  const min = Number(minute);
  const date = new Date(Date.UTC(y, m - 1, d, h, min));
  if (
    date.getUTCFullYear() !== y ||
    date.getUTCMonth() !== m - 1 ||
    date.getUTCDate() !== d ||
    date.getUTCHours() !== h ||
    date.getUTCMinutes() !== min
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
