import { stripCodeFromMarkdown } from '../rich-text/rich-text-plain.js';

/**
 * Извлечение внешних HTTP(S)-ссылок из текста сообщения (#1643, #211, #720).
 *
 * Единый источник правды для бэкенда (`link-extractor.ts` — витрина и превью)
 * и фронтенда (`link-preview-card.tsx`, `vault-list.tsx`). Понимает как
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
 * Гарантированная линейная сложность O(n) по длине входа (стековое
 * предсопоставление `[]` и `()`, однопроходный подсчёт скобок, кэш границ
 * неуспешного сканирования по строке) — защищён от ReDoS и алгоритмического DoS.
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

/**
 * Срезает хвостовую пунктуацию голого URL за строго O(n) без промежуточных аллокаций,
 * сохраняя сбалансированные `()` и `[]` (например, `(см. https://example.com/a_(b))`).
 */
function trimTrailingUrlPunctuation(raw: string): string {
  let openParen = 0;
  let closeParen = 0;
  let openBracket = 0;
  let closeBracket = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (ch === '(') openParen += 1;
    else if (ch === ')') closeParen += 1;
    else if (ch === '[') openBracket += 1;
    else if (ch === ']') closeBracket += 1;
  }

  let end = raw.length;
  while (end > 0) {
    const last = raw[end - 1]!;
    if (UNCONDITIONAL_TRAILING.has(last)) {
      end -= 1;
      continue;
    }
    if (last === ')' && closeParen > openParen) {
      closeParen -= 1;
      end -= 1;
      continue;
    }
    if (last === ']' && closeBracket > openBracket) {
      closeBracket -= 1;
      end -= 1;
      continue;
    }
    break;
  }
  return end === raw.length ? raw : raw.slice(0, end);
}

/**
 * Предвычисленные O(n)-индексы для разбора Markdown-ссылок без квадратичных откатов:
 * - `bracketLinkClose`: индекс `[` → индекс парной `]` (только если сразу за `]` идёт `(`);
 * - `parenClose`: индекс `(` → индекс парной `)` в пределах той же строки;
 * - кэши `noGtUntil` / `noDoubleQuoteUntil` / `noSingleQuoteUntil`: границы строк,
 *   в которых соответствующий закрывающий разделитель уже не найден.
 */
interface MarkdownScanIndex {
  bracketLinkClose: Map<number, number>;
  parenClose: Map<number, number>;
  lastCloseParen: number;
  lastQuote: number;
  noGtUntil: number;
  noDoubleQuoteUntil: number;
  noSingleQuoteUntil: number;
}

/** Строит `bracketLinkClose` и `parenClose` за один линейный проход O(n) по строке. */
function buildMarkdownScanIndex(text: string): MarkdownScanIndex {
  const bracketLinkClose = new Map<number, number>();
  const parenClose = new Map<number, number>();
  const bracketStack: number[] = [];
  const parenStack: number[] = [];

  for (let pos = 0; pos < text.length; pos += 1) {
    const ch = text[pos]!;
    if (ch === '\n' || ch === '\r') {
      bracketStack.length = 0;
      parenStack.length = 0;
      continue;
    }
    if (ch === '\\' && pos + 1 < text.length) {
      pos += 1;
      continue;
    }
    if (ch === '[') {
      bracketStack.push(pos);
    } else if (ch === ']') {
      const open = bracketStack.pop();
      if (open !== undefined && text[pos + 1] === '(') {
        bracketLinkClose.set(open, pos);
      }
    } else if (ch === '(') {
      parenStack.push(pos);
    } else if (ch === ')') {
      const open = parenStack.pop();
      if (open !== undefined) {
        parenClose.set(open, pos);
      }
    }
  }

  return {
    bracketLinkClose,
    parenClose,
    lastCloseParen: text.lastIndexOf(')'),
    lastQuote: Math.max(text.lastIndexOf('"'), text.lastIndexOf("'")),
    noGtUntil: -1,
    noDoubleQuoteUntil: -1,
    noSingleQuoteUntil: -1,
  };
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
 * и пробелы до закрывающей `)` на той же строке. Работает амортизированно O(1)
 * за счёт запрета вложенных `(` в `(...)`-title (CommonMark §4.7) и кэша
 * неуспешных границ кавычек в `scanIndex`. Возвращает индекс `)` или `-1`.
 */
function findMarkdownLinkCloseParen(
  text: string,
  from: number,
  scanIndex: MarkdownScanIndex,
): number {
  let pos = from;
  while (pos < text.length && (text[pos] === ' ' || text[pos] === '\t')) pos += 1;
  if (pos >= text.length) return -1;
  if (text[pos] === ')') return pos;

  const quote = text[pos];
  const closeQuote = quote === '"' ? '"' : quote === "'" ? "'" : quote === '(' ? ')' : null;
  if (!closeQuote) return -1;

  if (quote === '"' && pos < scanIndex.noDoubleQuoteUntil) return -1;
  if (quote === "'" && pos < scanIndex.noSingleQuoteUntil) return -1;

  pos += 1;
  while (pos < text.length && text[pos] !== '\n' && text[pos] !== '\r') {
    const ch = text[pos]!;
    if (ch === '\\' && pos + 1 < text.length) {
      pos += 2;
      continue;
    }
    // CommonMark §4.7: внутри `(...)`-title неэкранированная `(` запрещена.
    if (quote === '(' && ch === '(') return -1;
    if (ch === closeQuote) {
      pos += 1;
      while (pos < text.length && (text[pos] === ' ' || text[pos] === '\t')) pos += 1;
      return text[pos] === ')' ? pos : -1;
    }
    pos += 1;
  }

  // Дошли до конца строки/входа без закрывающей кавычки — кэшируем границу.
  if (quote === '"') scanIndex.noDoubleQuoteUntil = pos;
  else if (quote === "'") scanIndex.noSingleQuoteUntil = pos;
  return -1;
}

/**
 * Пытается разобрать Markdown-ссылку `[label](destination)` начиная с `[` в `start`.
 * Использует предвычисленный `scanIndex` — без квадратичных откатов на незакрытых
 * `[` и `(`. Возвращает `null`, если конструкция не является корректной ссылкой.
 */
function tryParseMarkdownLink(
  text: string,
  start: number,
  scanIndex: MarkdownScanIndex,
): MarkdownLinkMatch | null {
  const closeBracket = scanIndex.bracketLinkClose.get(start);
  if (closeBracket === undefined) return null;

  const openParen = closeBracket + 1;
  if (openParen >= scanIndex.lastCloseParen) return null;
  let pos = openParen + 1;
  while (pos < text.length && (text[pos] === ' ' || text[pos] === '\t')) pos += 1;
  if (pos >= text.length || text[pos] === '\n' || text[pos] === '\r') return null;

  let rawDest: string;
  let closeParen: number;

  if (text[pos] === '<') {
    // CommonMark angle-bracket destination: `[label](<https://example.com/a(b)>)`.
    if (pos < scanIndex.noGtUntil) return null;
    const destStart = pos + 1;
    pos = destStart;
    while (pos < text.length && text[pos] !== '\n' && text[pos] !== '\r' && text[pos] !== '>') {
      if (text[pos] === '\\' && pos + 1 < text.length) {
        pos += 2;
        continue;
      }
      if (text[pos] === '<') return null;
      pos += 1;
    }
    if (text[pos] !== '>') {
      scanIndex.noGtUntil = pos;
      return null;
    }
    rawDest = text.slice(destStart, pos);
    closeParen = findMarkdownLinkCloseParen(text, pos + 1, scanIndex);
    if (closeParen === -1) return null;
  } else {
    // Обычный destination без пробелов со сбалансированными `(...)`.
    const matchedCloseParen = scanIndex.parenClose.get(openParen);
    if (matchedCloseParen === undefined) {
      // Без парной `)` единственно возможный валидный случай — HTTP(S)-ссылка с
      // title в кавычках и непарной скобкой внутри (`[a](https://x "текст (1")`).
      // Быстрые отсечки O(1) и лимит вложенности `(` гарантируют линейное время.
      if (openParen >= scanIndex.lastQuote || !startsWithHttpScheme(text, pos)) return null;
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
          if (parenDepth > 2) return null;
        } else if (ch === ')') {
          if (parenDepth === 0) return null;
          parenDepth -= 1;
        }
        pos += 1;
      }
      if (parenDepth !== 0 || (text[pos] !== ' ' && text[pos] !== '\t')) return null;
      rawDest = text.slice(destStart, pos);
      closeParen = findMarkdownLinkCloseParen(text, pos, scanIndex);
      if (closeParen === -1) return null;
    } else {
      // Парная `)` известна заранее (O(1)): читаем destination в пределах [pos, matchedCloseParen].
      const destStart = pos;
      let parenDepth = 0;
      while (pos < matchedCloseParen) {
        const ch = text[pos]!;
        if (ch === ' ' || ch === '\t') break;
        if (ch === '\\' && pos + 1 < matchedCloseParen) {
          pos += 2;
          continue;
        }
        if (ch === '(') {
          parenDepth += 1;
          if (parenDepth > 2) return null;
        } else if (ch === ')') {
          if (parenDepth === 0) return null;
          parenDepth -= 1;
        }
        pos += 1;
      }
      if (parenDepth !== 0) return null;
      rawDest = text.slice(destStart, pos);
      closeParen =
        pos === matchedCloseParen
          ? matchedCloseParen
          : findMarkdownLinkCloseParen(text, pos, scanIndex);
      if (closeParen === -1) return null;
    }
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
  // Строим стековый индекс только когда в тексте вообще есть `](` —
  // иначе ветка Markdown-ссылок гарантированно не сработает (экономим аллокации).
  const scanIndex = searchable.includes('](') ? buildMarkdownScanIndex(searchable) : null;
  const urls: string[] = [];

  for (let i = 0; i < searchable.length && urls.length < maxUrls;) {
    const ch = searchable[i]!;

    // 1. Markdown-ссылка `[label](destination)`: берём destination, label не сканируем.
    if (ch === '[' && scanIndex) {
      const mdLink = tryParseMarkdownLink(searchable, i, scanIndex);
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
