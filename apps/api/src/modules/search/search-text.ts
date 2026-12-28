import { escapeLikePattern } from '../../core/database/like-pattern.js';
import { buildPrefixTsQueryParts } from './search-compound-tokens.js';

/**
 * Подготовка текста поисковой проекции (#952, Р8/Р15).
 *
 * - C0-управляющие символы (кроме `\n`/`\t`) вырезаются ДО записи в индекс:
 *   маркеры подсветки сниппета — это U+0001/U+0002, и сообщение чата с таким
 *   символом иначе сломало бы рендер фронта (чат допускает любые строки).
 * - title ≤ 500, body ≤ 4000 с многоточием: длинный body (описание задачи)
 *   не раздувает GIN и `ts_headline`.
 * - LIKE-шаблоны экранируют `%`/`_`/`\` (F1): поиск «%» — литерал.
 */

/** C0 без перевода строки и табуляции (U+0009/U+000A): линейный fast-path без лишних аллокаций. */
export function sanitizeSearchText(value: string): string {
  // Регулярка с явными control-символами запрещена линтером (no-control-regex):
  // проверяем по charCodeAt; при отсутствии C0 (99.9% строк) возвращаем исходную строку.
  let firstBad = -1;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 && code !== 0x09 && code !== 0x0a) {
      firstBad = i;
      break;
    }
  }
  if (firstBad < 0) return value;

  const chunks: string[] = [value.slice(0, firstBad), ' '];
  let sliceStart = firstBad + 1;
  for (let i = firstBad + 1; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 && code !== 0x09 && code !== 0x0a) {
      if (i > sliceStart) chunks.push(value.slice(sliceStart, i));
      chunks.push(' ');
      sliceStart = i + 1;
    }
  }
  if (sliceStart < value.length) chunks.push(value.slice(sliceStart));
  return chunks.join('');
}

/** Безопасно обрезает строку по длине UTF-16 без разрыва суррогатной пары на конце (#1269). */
export function safeSliceUtf16(value: string, maxLen: number): string {
  if (value.length <= maxLen) return value;
  let end = maxLen;
  if (end > 0) {
    const code = value.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  }
  return value.slice(0, end);
}

/** Убирает управляющие символы и ограничивает длину (многоточие — знак обрезки). */
export function clampSearchText(value: string, max: number): string {
  const text = sanitizeSearchText(value).trim();
  if (text.length <= max) return text;
  return `${safeSliceUtf16(text, Math.max(0, max - 1))}…`;
}

/** Префиксный LIKE: `q` → `q%` с экранированными метасимволами. */
export function likePrefixPattern(query: string): string {
  return `${escapeLikePattern(query)}%`;
}

/** Цифры номера для точной ноги: «ПП-123»/«123» → «123», иначе null. */
export function digitsOf(query: string): string | null {
  const compact = query.replace(/^ПП[-\s]*/iu, '').trim();
  return /^\d{1,12}$/u.test(compact) ? compact : null;
}

/**
 * Безопасный префиксный `tsquery` для частичного поиска по шифрам, кодам, кастомным
 * атрибутам и составным токенам с точкой/`@` (`205` → `205:*`, `a.puz` → `'a.puz':*`, #1395, #1801).
 * При наличии операторов websearch (`"`, `OR`, ведущий `-`) возвращает `null`, сохраняя
 * точную семантику `websearch_to_tsquery`.
 *
 * `minPrefixLength` позволяет для постраничного OCR-индекса `file_text_pages` отключить
 * префиксное расширение коротких 2-буквенных токенов (`"Ша"` → `null`), сохраняя их как
 * точные термины в `AND`-цепочке смешанных запросов (`"АС договор"` → `"АС & договор:*"`, #1774).
 */
export function buildPrefixTsQuery(query: string, minPrefixLength = 2): string | null {
  const parts = buildPrefixTsQueryParts(query, minPrefixLength);
  if (!parts) return null;
  if (parts.words && parts.literals) return `${parts.words} & ${parts.literals}`;
  return parts.words ?? parts.literals;
}

/**
 * Окно сниппета для exact/trigram-ног (#952, Р8): ±80 символов вокруг
 * первого вхождения слова запроса, маркеры `\u0001`/`\u0002`. Опечатка не
 * находится буквально — тогда отдаём начало текста без подсветки (строка
 * всё равно помечена «похоже на»).
 */
export function snippetAround(text: string, query: string, radius = 80): string {
  const clean = sanitizeSearchText(text).replace(/\s+/gu, ' ').trim();
  if (clean === '') return '';
  const cleanNormalized = clean.toLowerCase().replaceAll('ё', 'е');
  let at = -1;
  let length = 0;
  for (const token of query.trim().split(/\s+/u)) {
    if (token.length < 2) continue;
    // Поиск по исходной строке через экранированный RegExp `iu` с учётом `ё ↔ е` (#1269, #1964).
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[её]/giu, '[её]');
    const match = new RegExp(escaped, 'iu').exec(clean);
    if (match && match.index >= 0 && (at < 0 || match.index < at)) {
      at = match.index;
      length = match[0].length;
    } else if (at < 0) {
      const idx = cleanNormalized.indexOf(token.toLowerCase().replaceAll('ё', 'е'));
      if (idx >= 0) {
        at = idx;
        length = token.length;
      }
    }
  }
  let start = at < 0 ? 0 : Math.max(0, at - radius);
  let end =
    at < 0 ? Math.min(clean.length, radius * 2) : Math.min(clean.length, at + length + radius);
  // Не разрезаем UTF-16 суррогатную пару (вкл. висячий high surrogate в самом конце строки, #1269).
  if (start > 0 && start < clean.length) {
    const code = clean.charCodeAt(start);
    if (code >= 0xdc00 && code <= 0xdfff) start += 1;
  }
  if (end > start) {
    const prev = clean.charCodeAt(end - 1);
    if (prev >= 0xd800 && prev <= 0xdbff) end -= 1;
  }
  const core = clean.slice(start, end);
  const matchPos = at >= start && at + length <= end ? at - start : -1;
  const body =
    matchPos < 0
      ? core
      : `${core.slice(0, matchPos)}\u0001${core.slice(matchPos, matchPos + length)}\u0002${core.slice(matchPos + length)}`;
  return `${start > 0 ? '…' : ''}${body}${end < clean.length ? '…' : ''}`;
}
