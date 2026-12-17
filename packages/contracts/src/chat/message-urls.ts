import { stripCodeFromMarkdown } from '../rich-text/rich-text-plain.js';

/**
 * Извлечение внешних HTTP(S)-ссылок из текста сообщения (#1643, #211, #720).
 *
 * Единый источник правды для бэкенда (`link-extractor.ts` — витрина и превью)
 * и фронтенда (`link-preview-card.tsx` — `href` карточки превью). Понимает как
 * исторический `plain`-текст, так и расширенный Markdown из визуального редактора:
 * - удаляет fenced/inline блоки кода (`stripCodeFromMarkdown`), чтобы URL в
 *   примерах кода не порождали превью и записи в витрине;
 * - разбирает Markdown-ссылки `[label](url)` (в т.ч. автолинки Tiptap вида
 *   `[https://...](https://...)` с экранированием `\_` в видимой части, ссылки
 *   с заголовком `[label](url "title")` и `<url>` внутри скобок), извлекая
 *   именно целевой `url` без склейки с `label`;
 * - разбирает GFM-автоссылки `<https://...>` и обычные голые `http(s)://...`
 *   с аккуратным срезом хвостовой пунктуации и сохранением сбалансированных
 *   скобок в пути (например, Wikipedia `Foo_(bar)`).
 *
 * Однопроходный линейный сканер O(n) — защищён от ReDoS.
 */

/** Потолок ссылок по умолчанию (защита проекции `message_links` от мусорных строк). */
export const DEFAULT_MAX_MESSAGE_URLS = 50;

/** Символы, которые не могут завершать голый URL в живом тексте. */
const UNCONDITIONAL_TRAILING = new Set(['.', ',', ';', ':', '!', '?', '}', "'", '"', '>']);

/** Символы ASCII-пунктуации, которые CommonMark разрешает экранировать через `\`. */
const MARKDOWN_ESCAPABLE_RE = /\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g;

/** Проверяет, начинается ли строка с `http://` или `https://` на указанной позиции. */
function startsWithHttpScheme(text: string, index: number): boolean {
  const head = text.slice(index, index + 8).toLowerCase();
  return head.startsWith('https://') || head.startsWith('http://');
}

/** Является ли строка валидным непустым HTTP(S)-адресом длиннее одной схемы. */
function isNonEmptyHttpUrl(value: string): boolean {
  const lower = value.toLowerCase();
  if (lower.startsWith('https://')) return value.length > 'https://'.length;
  if (lower.startsWith('http://')) return value.length > 'http://'.length;
  return false;
}

/** Снимает CommonMark backslash-экранирование ASCII-пунктуации внутри link destination. */
function unescapeMarkdownDestination(raw: string): string {
  return raw.includes('\\') ? raw.replace(MARKDOWN_ESCAPABLE_RE, '$1') : raw;
}

/** Считает вхождения символа `ch` в строке. */
function countChar(value: string, ch: string): number {
  let count = 0;
  for (let i = 0; i < value.length; i += 1) {
    if (value[i] === ch) count += 1;
  }
  return count;
}

/**
 * Срезает хвостовую пунктуацию голого URL, сохраняя сбалансированные `()` и `[]`
 * (например, `(см. https://example.com/a_(b))` → `https://example.com/a_(b)`).
 */
function trimTrailingUrlPunctuation(raw: string): string {
  let end = raw.length;
  while (end > 0) {
    const last = raw[end - 1]!;
    if (UNCONDITIONAL_TRAILING.has(last)) {
      end -= 1;
      continue;
    }
    const slice = raw.slice(0, end);
    if (last === ')' && countChar(slice, ')') > countChar(slice, '(')) {
      end -= 1;
      continue;
    }
    if (last === ']' && countChar(slice, ']') > countChar(slice, '[')) {
      end -= 1;
      continue;
    }
    break;
  }
  return raw.slice(0, end);
}

/** Результат попытки разобрать Markdown-ссылку `[label](dest)` с позиции `start`. */
interface MarkdownLinkMatch {
  /** Извлечённый URL (или `null`, если destination не `http(s)://`, например `user:uuid`). */
  url: string | null;
  /** Индекс первого символа сразу после закрывающей `)`. */
  nextIndex: number;
}

/**
 * Пропускает опциональный заголовок Markdown-ссылки (`"..."`, `'...'`, `(...)`)
 * и пробелы до закрывающей `)` на той же строке. Возвращает индекс `)` или `-1`.
 */
function findMarkdownLinkCloseParen(text: string, from: number): number {
  let pos = from;
  while (pos < text.length && (text[pos] === ' ' || text[pos] === '\t')) pos += 1;
  if (pos >= text.length) return -1;
  if (text[pos] === ')') return pos;

  // Опциональный title в кавычках или скобках.
  const quote = text[pos];
  const closeQuote = quote === '"' ? '"' : quote === "'" ? "'" : quote === '(' ? ')' : null;
  if (!closeQuote) return -1;
  pos += 1;
  while (pos < text.length && text[pos] !== '\n') {
    if (text[pos] === '\\' && pos + 1 < text.length) {
      pos += 2;
      continue;
    }
    if (text[pos] === closeQuote) {
      pos += 1;
      while (pos < text.length && (text[pos] === ' ' || text[pos] === '\t')) pos += 1;
      return text[pos] === ')' ? pos : -1;
    }
    pos += 1;
  }
  return -1;
}

/**
 * Пытается разобрать Markdown-ссылку `[label](destination)` начиная с `[` в `start`.
 * Возвращает `null`, если конструкция не является корректной Markdown-ссылкой
 * на текущей строке (тогда внешний сканер продолжает обычную обработку).
 */
function tryParseMarkdownLink(text: string, start: number): MarkdownLinkMatch | null {
  // 1. Ищем парную `]` для `[label]` в пределах текущей строки (с учётом вложенных `[]` и `\`).
  let pos = start + 1;
  let bracketDepth = 1;
  while (pos < text.length && text[pos] !== '\n') {
    const ch = text[pos]!;
    if (ch === '\\' && pos + 1 < text.length) {
      pos += 2;
      continue;
    }
    if (ch === '[') {
      bracketDepth += 1;
    } else if (ch === ']') {
      bracketDepth -= 1;
      if (bracketDepth === 0) break;
    }
    pos += 1;
  }
  if (bracketDepth !== 0 || text[pos] !== ']' || text[pos + 1] !== '(') {
    return null;
  }

  // 2. Разбираем destination внутри `(...)`.
  pos += 2; // сразу после `(`
  while (pos < text.length && (text[pos] === ' ' || text[pos] === '\t')) pos += 1;
  if (pos >= text.length || text[pos] === '\n') return null;

  let rawDest: string;
  let closeParen: number;

  if (text[pos] === '<') {
    // CommonMark angle-bracket destination: `[label](<https://example.com/a(b)>)`.
    const destStart = pos + 1;
    pos = destStart;
    while (pos < text.length && text[pos] !== '\n' && text[pos] !== '>') {
      if (text[pos] === '\\' && pos + 1 < text.length) {
        pos += 2;
        continue;
      }
      if (text[pos] === '<') return null;
      pos += 1;
    }
    if (text[pos] !== '>') return null;
    rawDest = text.slice(destStart, pos);
    closeParen = findMarkdownLinkCloseParen(text, pos + 1);
    if (closeParen === -1) return null;
  } else {
    // Обычный destination без пробелов, допускающий сбалансированные `(...)`.
    const destStart = pos;
    let parenDepth = 0;
    while (pos < text.length) {
      const ch = text[pos]!;
      if (ch === '\n' || ch === '\r') return null;
      if (ch === ' ' || ch === '\t') break;
      if (ch === '\\' && pos + 1 < text.length) {
        pos += 2;
        continue;
      }
      if (ch === '(') {
        parenDepth += 1;
      } else if (ch === ')') {
        if (parenDepth === 0) break;
        parenDepth -= 1;
      }
      pos += 1;
    }
    if (parenDepth !== 0) return null;
    rawDest = text.slice(destStart, pos);
    closeParen = text[pos] === ')' ? pos : findMarkdownLinkCloseParen(text, pos);
    if (closeParen === -1) return null;
  }

  const dest = unescapeMarkdownDestination(rawDest.trim());
  const url = isNonEmptyHttpUrl(dest) ? dest : null;
  return { url, nextIndex: closeParen + 1 };
}

/**
 * Извлекает все внешние HTTP(S)-ссылки из текста сообщения (Markdown или plain)
 * в порядке появления (дубликаты сохраняются, не более `maxUrls`).
 */
export function extractHttpUrlsFromText(
  text: string,
  maxUrls = DEFAULT_MAX_MESSAGE_URLS,
): string[] {
  if (!text || maxUrls <= 0) return [];
  const searchable = stripCodeFromMarkdown(text);
  const urls: string[] = [];

  for (let i = 0; i < searchable.length && urls.length < maxUrls;) {
    const ch = searchable[i]!;

    // 1. Markdown-ссылка `[label](destination)`: берём destination, label не сканируем.
    if (ch === '[') {
      const mdLink = tryParseMarkdownLink(searchable, i);
      if (mdLink) {
        if (mdLink.url) urls.push(mdLink.url);
        i = mdLink.nextIndex;
        continue;
      }
      i += 1;
      continue;
    }

    // 2. GFM-автоссылка `<https://...>`.
    if (ch === '<' && startsWithHttpScheme(searchable, i + 1)) {
      let end = i + 1;
      while (end < searchable.length && !/[\s<>]/.test(searchable[end]!)) end += 1;
      if (searchable[end] === '>') {
        const candidate = searchable.slice(i + 1, end);
        if (isNonEmptyHttpUrl(candidate)) urls.push(candidate);
        i = end + 1;
        continue;
      }
    }

    // 3. Обычный голый URL `http(s)://...`.
    if ((ch === 'h' || ch === 'H') && startsWithHttpScheme(searchable, i)) {
      let end = i;
      while (end < searchable.length && !/[\s<>"']/.test(searchable[end]!)) end += 1;
      const candidate = trimTrailingUrlPunctuation(searchable.slice(i, end));
      if (isNonEmptyHttpUrl(candidate)) {
        urls.push(candidate);
      }
      i = Math.max(end, i + 1);
      continue;
    }

    i += 1;
  }

  return urls;
}

/**
 * Возвращает первую внешнюю HTTP(S)-ссылку из текста сообщения (Markdown или plain)
 * или `null`, если ссылок нет. Останавливает сканирование сразу после первого совпадения.
 */
export function firstHttpUrlFromText(text: string): string | null {
  return extractHttpUrlsFromText(text, 1)[0] ?? null;
}
