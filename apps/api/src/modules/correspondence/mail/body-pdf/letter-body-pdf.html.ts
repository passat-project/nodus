/**
 * Безопасная подготовка HTML и plain-text писем для рендера в PDF (Gotenberg/Chromium, #56, #1264).
 * Все проходы строго линейны O(N) — защита от ReDoS в главном event loop API на 10 МБ HTML.
 */

const BLOCK_STRIP_TAGS = new Set(['script', 'iframe', 'object']);

const escapeHtml = (value: string): string =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

/**
 * Понижает регистр строго для ASCII A–Z в O(N) (#1264): сохраняет 1-в-1 длину UTF-16,
 * исключая сдвиг индексов на символах вроде `İ` (U+0130 → `i\u0307`) при slice по `html`.
 */
function toAsciiLower(input: string): string {
  return input.replace(/[A-Z]+/g, (chunk) => chunk.toLowerCase());
}

/** Возвращает индекс закрывающего `>` тега с учётом кавычек, либо `-1` если тег не закрыт. */
function findTagEnd(html: string, from: number): number {
  let quote = 0;
  for (let i = from; i < html.length; i++) {
    const ch = html.charCodeAt(i);
    if (quote !== 0) {
      if (ch === quote) quote = 0;
      continue;
    }
    if (ch === 34 || ch === 39) {
      quote = ch;
    } else if (ch === 62) {
      return i;
    }
  }
  return -1;
}

/** Проверяет, заканчивается ли тег на `/>` (самозакрывающийся `<iframe .../>`). */
function isSelfClosingTag(html: string, openEnd: number): boolean {
  let i = openEnd - 1;
  while (i >= 0 && html.charCodeAt(i) <= 32) i--;
  return i >= 0 && html.charCodeAt(i) === 47;
}

/** Проверяет наличие `http-equiv="refresh"` внутри строки атрибутов `<meta ...>` за O(K). */
function hasMetaRefreshAttr(lower: string, start: number, end: number): boolean {
  let pos = start;
  while (pos < end) {
    const idx = lower.indexOf('http-equiv', pos);
    if (idx === -1 || idx >= end) return false;
    const beforeOk = idx === start || !isAsciiIdentChar(lower.charCodeAt(idx - 1));
    let cur = idx + 10;
    const afterOk = cur >= end || !isAsciiIdentChar(lower.charCodeAt(cur));
    if (beforeOk && afterOk) {
      while (cur < end && lower.charCodeAt(cur) <= 32) cur++;
      if (cur < end && lower.charCodeAt(cur) === 61) {
        cur++;
        while (cur < end && lower.charCodeAt(cur) <= 32) cur++;
        const quote =
          cur < end && (lower.charCodeAt(cur) === 34 || lower.charCodeAt(cur) === 39)
            ? lower.charCodeAt(cur)
            : 0;
        if (quote !== 0) cur++;
        while (cur < end && lower.charCodeAt(cur) <= 32) cur++;
        if (lower.startsWith('refresh', cur)) {
          const valEnd = cur + 7;
          const termOk =
            valEnd >= end ||
            (quote !== 0
              ? lower.charCodeAt(valEnd) === quote || lower.charCodeAt(valEnd) <= 32
              : lower.charCodeAt(valEnd) <= 32);
          if (termOk) return true;
        }
      }
    }
    pos = idx + 10;
  }
  return false;
}

function isAsciiLetter(code: number): boolean {
  return (code >= 97 && code <= 122) || (code >= 65 && code <= 90);
}

function isAsciiIdentChar(code: number): boolean {
  return isAsciiLetter(code) || (code >= 48 && code <= 57) || code === 45 || code === 95;
}

/** Ищет закрывающий тег `</tag ...>` после `from` и возвращает индекс его `>`, либо `-1`. */
function findClosingTagEnd(lower: string, tag: string, from: number): number {
  const needle = `</${tag}`;
  let pos = from;
  while (pos < lower.length) {
    const idx = lower.indexOf(needle, pos);
    if (idx === -1) return -1;
    let cur = idx + needle.length;
    if (cur < lower.length && isAsciiIdentChar(lower.charCodeAt(cur))) {
      pos = cur;
      continue;
    }
    while (cur < lower.length && lower.charCodeAt(cur) <= 32) cur++;
    if (cur < lower.length && lower.charCodeAt(cur) === 62) return cur;
    pos = cur;
  }
  return -1;
}

/**
 * Однопроходная O(N) санитизация HTML перед рендером в Chromium (defense-in-depth, #1264):
 * вырезает `<script>`, `<iframe>` (включая самозакрывающиеся), `<object>`, `<embed>`
 * и `<meta http-equiv="refresh">` без бэктрекинга регулярных выражений.
 */
export function sanitizeMailHtmlForPdf(html: string): string {
  const len = html.length;
  if (len === 0) return html;
  const lower = toAsciiLower(html);
  const out: string[] = [];
  let copiedUpTo = 0;
  let pos = 0;

  while (pos < len) {
    const lt = lower.indexOf('<', pos);
    if (lt === -1) break;

    let nameEnd = lt + 1;
    while (nameEnd < len && isAsciiLetter(lower.charCodeAt(nameEnd))) nameEnd++;
    if (nameEnd === lt + 1) {
      pos = lt + 1;
      continue;
    }
    // После имени тега должен быть конец, пробел, `/` или `>`.
    const boundary = nameEnd < len ? lower.charCodeAt(nameEnd) : 62;
    if (boundary > 32 && boundary !== 47 && boundary !== 62) {
      pos = nameEnd;
      continue;
    }

    const tag = lower.slice(lt + 1, nameEnd);
    const isBlock = BLOCK_STRIP_TAGS.has(tag);
    const isEmbed = tag === 'embed';
    const isMeta = tag === 'meta';
    if (!isBlock && !isEmbed && !isMeta) {
      pos = nameEnd;
      continue;
    }

    const openEnd = findTagEnd(html, nameEnd);
    if (openEnd === -1) {
      if (isMeta) {
        // Незакрытый `<meta ...` без `>` — дальше до конца строки валидного тега нет.
        break;
      }
      // Незакрытый опасный тег (`<script`, `<iframe`, `<object`, `<embed`) вырезаем до конца.
      out.push(html.slice(copiedUpTo, lt));
      copiedUpTo = len;
      break;
    }

    if (isMeta) {
      if (hasMetaRefreshAttr(lower, nameEnd, openEnd)) {
        out.push(html.slice(copiedUpTo, lt));
        copiedUpTo = openEnd + 1;
      }
      pos = openEnd + 1;
      continue;
    }

    if (isEmbed || isSelfClosingTag(html, openEnd)) {
      out.push(html.slice(copiedUpTo, lt));
      copiedUpTo = openEnd + 1;
      pos = openEnd + 1;
      continue;
    }

    // Парный опасный блок: ищем соответствующий закрывающий `</tag>`.
    const closeEnd = findClosingTagEnd(lower, tag, openEnd + 1);
    out.push(html.slice(copiedUpTo, lt));
    if (closeEnd === -1) {
      copiedUpTo = len;
      break;
    }
    copiedUpTo = closeEnd + 1;
    pos = closeEnd + 1;
  }

  if (copiedUpTo === 0) return html;
  if (copiedUpTo < len) out.push(html.slice(copiedUpTo));
  return out.join('');
}

/** Ищет позицию сразу после открывающего `<head ...>` за O(N) без регекса. */
function findAfterHeadTag(html: string): number {
  const lower = toAsciiLower(html);
  let pos = 0;
  while (pos < lower.length) {
    const idx = lower.indexOf('<head', pos);
    if (idx === -1) return -1;
    const afterName = idx + 5;
    const boundary = afterName < lower.length ? lower.charCodeAt(afterName) : 62;
    if (boundary <= 32 || boundary === 62 || boundary === 47) {
      const end = findTagEnd(html, afterName);
      return end === -1 ? -1 : end + 1;
    }
    pos = afterName;
  }
  return -1;
}

/** Печатный вид HTML-письма: белый лист, чёрный текст — тёмные письма
 *  остаются читаемыми в копии (инъекция в head, картинки не трогаем). */
export function printHtml(rawHtml: string): string {
  const html = sanitizeMailHtmlForPdf(rawHtml);
  const style =
    '<style>body{background:#fff!important;color:#000!important}body *{background-color:transparent!important}</style>';
  const at = findAfterHeadTag(html);
  if (at !== -1) {
    return `${html.slice(0, at)}${style}${html.slice(at)}`;
  }
  return `${style}${html}`;
}

/** Текст письма — читательской колонкой (как вкладка «Текст письма»). */
export function plainHtml(text: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><style>pre{white-space:pre-wrap;overflow-wrap:anywhere;font:14px/1.6 serif;margin:0}</style></head><body><pre>${escapeHtml(text)}</pre></body></html>`;
}
