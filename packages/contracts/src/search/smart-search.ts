import { getLayoutFallbackQuery } from './keyboard-layout.js';

/** Приводит строку к нижнему регистру и уравнивает `ё` → `е` для умного поиска (#1939). */
function normalizeSearchText(value: string): string {
  return value.toLowerCase().replaceAll('ё', 'е');
}

/** Удаляет дефисы, слэши, точки, кавычки и прочие разделители из уже нормализованной строки. */
function stripSearchSeparators(normalized: string): string {
  return normalized.replace(/[^\p{L}\p{N}]+/gu, '');
}

/** Токен умного поиска: исходная нормализованная форма (`ё → е`, нижний регистр) и форма без разделителей (`-`/`/`/`.`/кавычек). */
export interface SmartSearchToken {
  readonly raw: string;
  readonly compact: string;
}

/** Максимум токенов в одном запросе умного поиска (защита от деградации при вставке длинных абзацев, #1964). */
export const MAX_SMART_SEARCH_TOKENS = 8;

interface PreparedSmartQuery {
  readonly normalized: string;
  readonly tokens: readonly SmartSearchToken[];
}

/**
 * Разбирает строку поиска в список нормализованных токенов (`ё → е`, нижний регистр,
 * отдельная форма без разделителей `-`/`/`/`.`/кавычек). Одиночные знаки пунктуации
 * вроде «—» отфильтровываются, если есть хотя бы один буквенно-цифровой токен.
 * Используется как единая грамматика клиентских пикеров и серверных списков (#1939, #1964).
 */
export function prepareSmartSearchTokens(
  query: string,
  maxTokens = MAX_SMART_SEARCH_TOKENS,
): SmartSearchToken[] {
  const normalized = normalizeSearchText(query).trim();
  if (!normalized) return [];
  const all = normalized
    .split(/\s+/)
    .filter(Boolean)
    .map((raw) => ({ raw, compact: stripSearchSeparators(raw) }));
  const alnum = all.filter((token) => token.compact.length > 0);
  const selected = alnum.length > 0 ? alnum : all;
  return selected.slice(0, maxTokens);
}

/** Предварительно разбирает запрос один раз до цикла фильтрации, избегая повторных аллокаций (#1939). */
function prepareSmartQuery(query: string): PreparedSmartQuery | null {
  const normalized = normalizeSearchText(query).trim();
  if (!normalized) return null;
  const tokens = normalized
    .split(/\s+/)
    .filter(Boolean)
    .map((raw) => ({ raw, compact: stripSearchSeparators(raw) }));
  return { normalized, tokens };
}

/** Сопоставляет `haystack` с уже разобранным запросом `PreparedSmartQuery`. */
function matchesPreparedSmartQuery(haystack: string, prepared: PreparedSmartQuery): boolean {
  const normalizedHaystack = normalizeSearchText(haystack);
  if (normalizedHaystack.includes(prepared.normalized)) return true;

  // Если в запросе есть хоть одна буква/цифра, одиночные токены-разделители вроде «—» пропускаем,
  // чтобы копирование «08-25 — Название» находило проект; чисто пунктуационный запрос («---») даёт false.
  const hasAlnumToken = prepared.tokens.some((t) => t.compact.length > 0);
  if (!hasAlnumToken) return false;

  let compactedHaystack: string | null = null;
  for (const { raw, compact } of prepared.tokens) {
    if (!compact) continue;
    if (normalizedHaystack.includes(raw)) continue;
    if (compactedHaystack === null) {
      compactedHaystack = stripSearchSeparators(normalizedHaystack);
    }
    if (!compactedHaystack.includes(compact)) return false;
  }

  return true;
}

/**
 * Умное сопоставление текста со строкой поиска в пикерах и выпадающих списках (#1939):
 * - не чувствительно к регистру и `ё/е`;
 * - поддерживает многословный поиск (токены через пробел в любом порядке: `5023 западный`);
 * - игнорирует дефисы/слэши/точки/кавычки в шифрах (`5023` находит `50-23`, `50/23`, `50.23`),
 *   а также одиночные разделители вроде `—` при копировании названия с шифром.
 * Для автосмены раскладки используйте `filterSmartSearch`.
 */
export function matchesSmartSearch(haystack: string, query: string): boolean {
  const prepared = prepareSmartQuery(query);
  if (!prepared) return true;
  return matchesPreparedSmartQuery(haystack, prepared);
}

/**
 * Фильтрует массив умным поиском (`matchesSmartSearch`) с fallback по раскладке клавиатуры:
 * находит проекты/сущности без дефисов (`5023` → `50-23`), по нескольким словам в любом порядке
 * (`3923 14` → `39-23 ... 14 квартал`) и при забытой раскладке (`ctdthy` → `Северный`).
 */
export function filterSmartSearch<T>(
  items: readonly T[],
  query: string,
  getText: (item: T) => string,
): T[] {
  const trimmed = query.trim();
  if (!trimmed) return [...items];

  const directPrepared = prepareSmartQuery(trimmed);
  if (!directPrepared) return [...items];

  const direct = items.filter((item) => matchesPreparedSmartQuery(getText(item), directPrepared));
  if (direct.length > 0) return direct;

  const fallback = getLayoutFallbackQuery(trimmed);
  if (!fallback) return direct;

  const fallbackPrepared = prepareSmartQuery(fallback);
  if (!fallbackPrepared) return direct;

  return items.filter((item) => matchesPreparedSmartQuery(getText(item), fallbackPrepared));
}
