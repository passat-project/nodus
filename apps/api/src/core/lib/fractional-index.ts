/**
 * Fractional-index ключи порядка (core/lib: используют и задачи — колонки
 * осей, и структура проекта — порядок узлов #467; канон трека 1: TEXT на
 * обеих осях, keyset `(order, id)`). Ключ — строка цифр base62 в БАЙТОВОМ
 * порядке ('0'<'9'<'A'<'Z'<'a'<'z'); колонки в БД — COLLATE "C", иначе
 * локальная коллация переставит регистры. Ключ никогда не оканчивается на
 * '0' — между любыми двумя ключами всегда есть третий. Алгоритм — midpoint
 * дробной части (rocicorp/fractional-indexing, Evan Wallace «Implementing
 * Fractional Indexing»).
 */
const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

function digit(ch: string | undefined): number {
  const value = ch === undefined ? 0 : DIGITS.indexOf(ch);
  if (value < 0) throw new Error(`fractional-index: invalid digit "${ch}"`);
  return value;
}

/** Середина между a и b (b = null — «бесконечность»), a < b. */
function midpoint(a: string, b: string | null): string {
  if (b !== null) {
    let n = 0;
    while ((a[n] ?? '0') === b[n]) n++;
    if (n > 0) return b.slice(0, n) + midpoint(a.slice(n), b.slice(n));
  }
  const da = digit(a[0]);
  const db = b === null ? DIGITS.length : digit(b[0]);
  if (db - da > 1) return DIGITS[Math.round((da + db) / 2)]!;
  if (b !== null && b.length > 1) return b.slice(0, 1);
  return DIGITS[da]! + midpoint(a.slice(1), null);
}

/** Ключ строго между before и after (null — край колонки). */
export function keyBetween(before: string | null, after: string | null): string {
  if (before !== null && after !== null && before >= after) {
    throw new Error(`fractional-index: "${before}" >= "${after}"`);
  }
  if (before !== null && before.endsWith('0')) throw new Error('fractional-index: trailing zero');
  if (after !== null && (after === '' || after.endsWith('0'))) {
    throw new Error('fractional-index: invalid upper key');
  }
  return midpoint(before ?? '', after);
}

const VALID_KEY_RE = /^[0-9A-Za-z]+$/;

/** Проверяет, пригоден ли ключ для `keyBetween` (непустой base62 без хвостового `'0'`). */
export function isValidOrderKey(key: string): boolean {
  return key.length > 0 && !key.endsWith('0') && VALID_KEY_RE.test(key);
}

/**
 * Приводит нижнюю границу к валидному ключу без потери порядка (#1448):
 * ключ с хвостовым `'0'` (например `'a0000010'` из импорта Bitrix24) получает
 * `'1'` в конец (`'a00000101' > 'a0000010'`). Пустой или не-base62 ключ → null.
 */
function normalizeLowerKey(key: string | null): string | null {
  if (key === null || key.length === 0 || !VALID_KEY_RE.test(key)) return null;
  return key.endsWith('0') ? `${key}1` : key;
}

/**
 * Приводит верхнюю границу к валидному ключу, который не превышает исходный (#1448):
 * хвостовые нули отбрасываются (`'a000001' < 'a0000010'`), чтобы вставленный
 * ключ оказался строго перед исходной записью в `COLLATE "C"`. Если ключ
 * состоял только из нулей или был невалиден → `'1'` (минимальная безопасная
 * верхняя граница) или null.
 */
function normalizeUpperKey(key: string | null): string | null {
  if (key === null || key.length === 0 || !VALID_KEY_RE.test(key)) return null;
  if (!key.endsWith('0')) return key;
  const trimmed = key.replace(/0+$/, '');
  return trimmed.length > 0 ? trimmed : '1';
}

/**
 * Защищённый вариант `keyBetween` для репозиториев (#1448): не падает с 500 на
 * унаследованных ключах с хвостовым `'0'`, пустых строках или дублях границ
 * (`before >= after`), всегда возвращая валидный base62-ключ без хвостового `'0'`.
 */
export function safeKeyBetween(before: string | null, after: string | null): string {
  const low = normalizeLowerKey(before);
  const high = normalizeUpperKey(after);
  if (low !== null && high !== null && low >= high) {
    return keyBetween(low, null);
  }
  return keyBetween(low, high);
}
