/**
 * Нормализация внешнего HTML (Word / Google Docs / ONLYOFFICE / браузер) при вставке в
 * редакторы Nodus (#2042, #2080):
 * - чистит артефакты Microsoft Office (`<o:p>`, условные комментарии, `MsoListParagraph`,
 *   многоуровневую нумерацию `1.1.`/`2.3.1.`, невидимые `\u200B`/`\uFEFF`/`\u00AD` и `\u00A0`);
 * - снимает ложную жирность Google Docs без затрагивания `mso-bidi-font-weight:normal` Word
 *   и не превращает подчёркивание внутри `<a>` в `<u>`;
 * - преобразует инлайн-стили в семантические теги и разворачивает внешние `<ul>`/`<ol>`.
 */
import { extractPlainFromDom, sanitizeClipboardHtml } from './rich-text-clipboard.js';
import { cleanClipboardPlainText } from './rich-text-list-commands.js';

export { cleanClipboardPlainText };

/** Текст пункта уже начинается с нумерации (`10. ` / `1.1. ` / `1) `) или маркера (`- `, `• `). */
const EXISTING_ORDERED_PREFIX_RE = /^\s*\d{1,9}(?:\.\d{1,9})*[.)]?\s/u;
const EXISTING_BULLET_PREFIX_RE = /^\s*(?:[-*+•–—])\s/u;
/** Предельная глубина рекурсии при развороте вложенных списков и верхний порог внешнего HTML. */
const MAX_LIST_DEPTH = 8;
export const MAX_EXTERNAL_HTML_CHARS = 256_000;
/** Заякоренные проверки CSS-свойств (не срабатывают на `mso-bidi-font-weight` / `mso-bidi-font-style`). */
const INLINE_FONT_WEIGHT_NORMAL_RE =
  /(?:^|[;\s])font-weight\s*:\s*(?:normal|[1-5]00)(?:\s*;|\s*$)/i;
const INLINE_FONT_WEIGHT_BOLD_RE = /(?:^|[;\s])font-weight\s*:\s*(?:bold|[6-9]00)(?:\s*;|\s*$)/i;
const INLINE_FONT_STYLE_ITALIC_RE = /(?:^|[;\s])font-style\s*:\s*italic(?:\s*;|\s*$)/i;
const INLINE_UNDERLINE_RE = /(?:^|[;\s])text-decoration(?:-line)?\s*:[^;:]{0,120}underline/i;
const INLINE_STRIKE_RE = /(?:^|[;\s])text-decoration(?:-line)?\s*:[^;:]{0,120}line-through/i;
/** Признак реального смыслового форматирования в уже очищенном HTML из `body` (без `<head><style>`). */
const MEANINGFUL_RICH_TAG_RE =
  /<(?:strong|b|em|i|u|s|del|code|pre|blockquote|mark|h[1-6]|ul|ol)(?:[\s>]|$)|<a\s+href=|<span\s+data-rt-color=/iu;
/** Нумерованный маркер Word `mso-list:Ignore` (`10.`, `1)`, `а)`, `1.1.`, `2.3.1.`, `1.2)`). */
const WORD_ORDERED_MARKER_RE = /^(?:\d{1,9}(?:\.\d{1,9})+[.)]?|(?:\d{1,9}|[a-zа-яё])[.)])$/iu;

/**
 * Линейно (за O(N), без ReDoS) удаляет скрытые условные комментарии Microsoft Office
 * (`<!--[if ...]>...<![endif]-->`), сохраняя видимый текст после открытых маркеров вида
 * `<!--[if !supportLists]-->...<!--[endif]-->` (HTML5/Outlook/Word Web).
 */
function stripOfficeConditionalComments(html: string): string {
  if (!html.includes('<!--[if')) return html;
  let out = '';
  let pos = 0;
  while (pos < html.length) {
    const start = html.indexOf('<!--[if', pos);
    if (start === -1) {
      out += html.slice(pos);
      break;
    }
    out += html.slice(pos, start);
    const gtIdx = html.indexOf('>', start + 7);
    const commentEnd = html.indexOf('-->', start + 7);
    // Если открывающий тег сам является обычным HTML-комментарием (`<!--[if !supportLists]-->`),
    // удаляем только сам комментарий, чтобы не вырезать видимый текст до следующего `<![endif]-->`.
    if (commentEnd !== -1 && (gtIdx === -1 || commentEnd + 2 === gtIdx)) {
      pos = commentEnd + 3;
      continue;
    }
    const endTag = '<![endif]-->';
    const end = html.indexOf(endTag, start + 7);
    if (end === -1) {
      pos = commentEnd === -1 ? html.length : commentEnd + 3;
      continue;
    }
    pos = end + endTag.length;
  }
  return out;
}

/** Нормализует артефакты Microsoft Word / Google Docs / ONLYOFFICE на уровне `body` DOM. */
function normalizeOfficeMarkup(root: Element, doc: Document): void {
  for (const el of Array.from(root.querySelectorAll('*'))) {
    const tag = el.tagName.toUpperCase();
    if (tag === 'O:P') {
      const cleaned = cleanClipboardPlainText(el.textContent ?? '').trim();
      if (!cleaned) {
        el.remove();
      } else {
        const parent = el.parentNode;
        if (parent) {
          while (el.firstChild) parent.insertBefore(el.firstChild, el);
          parent.removeChild(el);
        }
      }
      continue;
    }
    if (tag === 'STRIKE') {
      const s = doc.createElement('s');
      while (el.firstChild) s.appendChild(el.firstChild);
      el.replaceWith(s);
    }
  }

  for (const span of Array.from(root.querySelectorAll('span[style]'))) {
    const style = span.getAttribute('style') ?? '';
    if (!/mso-list\s*:\s*ignore/i.test(style)) continue;
    const rawMarker = cleanClipboardPlainText(span.textContent ?? '').trim();
    const prefix = WORD_ORDERED_MARKER_RE.test(rawMarker) ? `${rawMarker} ` : '- ';
    span.replaceWith(doc.createTextNode(prefix));
  }

  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    textNodes.push(n as Text);
  }
  for (const textNode of textNodes) {
    if (textNode.parentElement?.closest('code, pre')) continue;
    const original = textNode.nodeValue ?? '';
    const cleaned = cleanClipboardPlainText(original);
    if (cleaned !== original) textNode.nodeValue = cleaned;
  }
}

/** Нормализует инлайн-стили Word / Google Docs в семантические HTML-теги до allowlist-санитайза. */
function normalizeExternalInlineStyles(root: Element, doc: Document): void {
  const elements = Array.from(root.querySelectorAll('b, strong, span, font, p, div'));
  for (const el of elements) {
    const tag = el.tagName.toUpperCase();
    const style = el.getAttribute('style') ?? '';
    if (!style) continue;

    if ((tag === 'B' || tag === 'STRONG') && INLINE_FONT_WEIGHT_NORMAL_RE.test(style)) {
      const parent = el.parentNode;
      if (!parent) continue;
      while (el.firstChild) parent.insertBefore(el.firstChild, el);
      parent.removeChild(el);
      continue;
    }

    if (tag === 'B' || tag === 'STRONG') continue;
    const isBold = INLINE_FONT_WEIGHT_BOLD_RE.test(style);
    const isItalic = INLINE_FONT_STYLE_ITALIC_RE.test(style);
    // Внутри `<a href>` подчёркивание — стандартный стиль гиперссылки Word/браузера, не `<u>`.
    const isUnderline = INLINE_UNDERLINE_RE.test(style) && !el.closest('a[href]');
    const isStrike = INLINE_STRIKE_RE.test(style);
    if (!isBold && !isItalic && !isUnderline && !isStrike) continue;

    const frag = doc.createDocumentFragment();
    while (el.firstChild) frag.appendChild(el.firstChild);
    let wrapped: Node = frag;
    const wrapIn = (tagName: string, attrs?: Record<string, string>) => {
      const next = doc.createElement(tagName);
      if (attrs) {
        for (const [k, v] of Object.entries(attrs)) next.setAttribute(k, v);
      }
      next.appendChild(wrapped);
      wrapped = next;
    };
    if (isStrike) wrapIn('s');
    if (isUnderline) wrapIn('u', { 'data-rt-u': '' });
    if (isItalic) wrapIn('em');
    if (isBold) wrapIn('strong');
    el.appendChild(wrapped);
  }
}

/** Добавляет текстовый префикс (`10. ` или `- `) в начало первого содержимого абзаца. */
function prependPrefixToNode(target: Element, prefix: string, doc: Document): void {
  const firstEl = target.firstElementChild;
  if (firstEl && firstEl.tagName.toUpperCase() === 'P') {
    firstEl.insertBefore(doc.createTextNode(prefix), firstEl.firstChild);
    return;
  }
  target.insertBefore(doc.createTextNode(prefix), target.firstChild);
}

/** Рекурсивно разворачивает `<ul>`/`<ol>` в плоский набор `<p>` с сохранением исходной нумерации
 *  (`start`) и всех вложенных инлайн-тегов (`<strong>`, `<em>`, `<u>`, `<a>`, `<code>`). */
function flattenListElement(listEl: Element, doc: Document, depth: number): DocumentFragment {
  const frag = doc.createDocumentFragment();
  if (depth > MAX_LIST_DEPTH) {
    const p = doc.createElement('p');
    p.textContent = listEl.textContent ?? '';
    frag.appendChild(p);
    return frag;
  }

  const isOrdered = listEl.tagName.toUpperCase() === 'OL';
  const rawStart = Number.parseInt(listEl.getAttribute('start') ?? '1', 10);
  const start = Number.isFinite(rawStart) && rawStart >= 1 && rawStart <= 999_999 ? rawStart : 1;

  let itemIdx = 0;
  for (const child of Array.from(listEl.children)) {
    const childTag = child.tagName.toUpperCase();
    if (childTag === 'UL' || childTag === 'OL') {
      frag.appendChild(flattenListElement(child, doc, depth + 1));
      continue;
    }
    if (childTag !== 'LI') continue;

    const nestedLists: Element[] = [];
    const ownParagraph = doc.createElement('p');
    for (const liChild of Array.from(child.childNodes)) {
      if (liChild.nodeType === Node.ELEMENT_NODE) {
        const tag = (liChild as Element).tagName.toUpperCase();
        if (tag === 'UL' || tag === 'OL') {
          nestedLists.push(liChild as Element);
          continue;
        }
        if (tag === 'P' || tag === 'DIV') {
          if (ownParagraph.childNodes.length > 0) {
            ownParagraph.appendChild(doc.createElement('br'));
          }
          while (liChild.firstChild) ownParagraph.appendChild(liChild.firstChild);
          continue;
        }
      }
      ownParagraph.appendChild(liChild);
    }

    const ownText = ownParagraph.textContent ?? '';
    if (ownText.trim().length > 0) {
      const prefix = isOrdered ? `${start + itemIdx}. ` : '- ';
      const alreadyPrefixed = isOrdered
        ? EXISTING_ORDERED_PREFIX_RE.test(ownText)
        : EXISTING_BULLET_PREFIX_RE.test(ownText);
      if (!alreadyPrefixed) prependPrefixToNode(ownParagraph, prefix, doc);
      frag.appendChild(ownParagraph);
    }
    itemIdx += 1;

    for (const nested of nestedLists) {
      frag.appendChild(flattenListElement(nested, doc, depth + 1));
    }
  }
  return frag;
}

/** Разбирает внешний HTML через инертный `DOMParser` и применяет единую нормализацию. */
function parseAndNormalizeExternalHtml(html: string): Document | null {
  if (!html || html.length > MAX_EXTERNAL_HTML_CHARS) return null;
  const cleanedRaw = stripOfficeConditionalComments(html);
  // Фрагмент без явного `<body>` оборачиваем в `<body>...</body>`, иначе HTML5-парсер при
  // отключённом скриптинге выносит блочные дети (`<ul>`, `<p>`) из `<noscript>` в `<head>` → `<body>`.
  const wrapped = /<body[\s>]/iu.test(cleanedRaw) ? cleanedRaw : `<body>${cleanedRaw}</body>`;
  const parsed = new DOMParser().parseFromString(wrapped, 'text/html');
  normalizeOfficeMarkup(parsed.body, parsed);
  normalizeExternalInlineStyles(parsed.body, parsed);
  return parsed;
}

/** Безопасно извлекает чистый текст строго из уже очищенного HTML (исключает `<style>`/`<script>`). */
function extractSafePlainFromSanitized(sanitized: string | null): string {
  if (!sanitized) return '';
  const doc = new DOMParser().parseFromString(sanitized, 'text/html');
  return cleanClipboardPlainText(extractPlainFromDom(doc.body));
}

/** Проверяет, содержит ли уже очищенный HTML из `body` реальное смысловое форматирование. */
export function hasMeaningfulRichHtml(sanitizedHtml: string | null): boolean {
  return Boolean(sanitizedHtml && MEANINGFUL_RICH_TAG_RE.test(sanitizedHtml));
}

/** Результат однопроходного разбора и очистки внешнего HTML буфера обмена. */
export interface AnalyzedExternalHtml {
  /** Очищенный безопасный HTML (без `<head><style>`, пустых `<span>`/`<a>` и артефактов Office). */
  sanitized: string | null;
  /** `true`, если в очищенном теле документа действительно осталось смысловое форматирование. */
  hasFormatting: boolean;
  /** `true`, если в очищенном теле есть реальная HTML-таблица `<table>`. */
  hasTable: boolean;
  /** `true`, если в очищенном теле есть непустой список `<ul>`/`<ol>`, развёрнутый в `flattenedList`. */
  hasList: boolean;
  /** Развёрнутый в плоские абзацы вариант списка (при `hasList === true`). */
  flattenedList: string | null;
  /** Очищенный чистый текст строго из санитизированного DOM (резерв при пустом `text/plain`). */
  plainFallback: string;
}

/** За один проход `DOMParser` очищает внешний HTML, определяет реальные таблицы/списки/стили
 *  и готовит развёрнутый вариант списка + безопасный `plainFallback` (без `<style>`/`<script>`). */
export function analyzeExternalHtml(html: string): AnalyzedExternalHtml {
  const parsed = parseAndNormalizeExternalHtml(html);
  if (!parsed) {
    return {
      sanitized: null,
      hasFormatting: false,
      hasTable: false,
      hasList: false,
      flattenedList: null,
      plainFallback: '',
    };
  }
  const sanitized = sanitizeClipboardHtml(parsed.body);
  if (!sanitized) {
    return {
      sanitized: null,
      hasFormatting: false,
      hasTable: false,
      hasList: false,
      flattenedList: null,
      plainFallback: '',
    };
  }

  // Повторно разбираем уже санитизированный фрагмент (малый чистый DOM без `<script>`/`<style>`/`<noscript>`),
  // чтобы проверять реальные `<table>` и непустые `<ul>`/`<ol>` и извлечь безопасный `plainFallback`.
  const cleanDoc = new DOMParser().parseFromString(sanitized, 'text/html');
  const plainFallback = cleanClipboardPlainText(extractPlainFromDom(cleanDoc.body));
  const hasTable = Boolean(cleanDoc.body.querySelector('table'));

  let hasList = false;
  let flattenedList: string | null = null;
  if (!hasTable) {
    const topLists = Array.from(cleanDoc.body.querySelectorAll('ul, ol')).filter(
      (el) => !el.parentElement?.closest('ul, ol'),
    );
    const hasNonEmptyList = topLists.some((el) => (el.textContent ?? '').trim().length > 0);
    if (hasNonEmptyList) {
      for (const listEl of topLists) {
        const replacement = flattenListElement(listEl, cleanDoc, 0);
        listEl.parentNode?.replaceChild(replacement, listEl);
      }
      flattenedList = sanitizeClipboardHtml(cleanDoc.body);
      hasList = Boolean(flattenedList);
    }
  }

  return {
    sanitized,
    hasFormatting: hasMeaningfulRichHtml(sanitized),
    hasTable,
    hasList,
    flattenedList,
    plainFallback: plainFallback || extractSafePlainFromSanitized(flattenedList),
  };
}

/** Очищает внешний HTML (Word/Google Docs/браузер) и возвращает безопасный HTML без чужих стилей. */
export function sanitizeExternalHtml(html: string): string | null {
  return analyzeExternalHtml(html).sanitized;
}

/** Разворачивает внешние HTML-списки (`<ul>`/`<ol>`) в обычные абзацы-строки с сохранением
 *  номеров `start` и всего инлайн-форматирования (`strong`/`em`/`u`/`s`/`a`/`code`) (#2042). */
export function flattenExternalHtmlLists(html: string): string | null {
  return normalizeExternalListHtml(html).flattened;
}

/** Возвращает оба представления внешнего списка: очищенный исходник со списками и развёрнутые строки. */
export function normalizeExternalListHtml(html: string): {
  flattened: string | null;
  originalListHtml: string | null;
} {
  const analyzed = analyzeExternalHtml(html);
  return {
    flattened: analyzed.flattenedList ?? analyzed.sanitized,
    originalListHtml: analyzed.hasList ? analyzed.sanitized : null,
  };
}
