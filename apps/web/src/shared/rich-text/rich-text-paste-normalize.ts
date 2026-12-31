/**
 * Нормализация внешнего HTML (Word / Google Docs / ONLYOFFICE / браузер) при вставке в
 * редакторы Nodus (#2042, #2080):
 * - чистит артефакты Microsoft Office (`<o:p>`, условные комментарии, `MsoListParagraph`,
 *   невидимые `\u200B`/`\uFEFF`/`\u00AD` и `\u00A0` → пробел);
 * - снимает ложную жирность Google Docs и не превращает подчёркивание внутри `<a>` в `<u>`;
 * - преобразует инлайн-стили в семантические теги и разворачивает внешние `<ul>`/`<ol>`.
 */
import { extractPlainFromDom, sanitizeClipboardHtml } from './rich-text-clipboard.js';

/** Текст пункта уже начинается с нумерации (`10. ` / `1) `) или маркера (`- `, `• `). */
const EXISTING_ORDERED_PREFIX_RE = /^\s*\d{1,9}[.)]\s/u;
const EXISTING_BULLET_PREFIX_RE = /^\s*(?:[-*+•–—])\s/u;
/** Предельная глубина рекурсии при развороте вложенных списков и верхний порог внешнего HTML. */
const MAX_LIST_DEPTH = 8;
export const MAX_EXTERNAL_HTML_CHARS = 256_000;
const INLINE_UNDERLINE_RE = /text-decoration(?:-line)?\s*:[^;:]{0,120}underline/i;
const INLINE_STRIKE_RE = /text-decoration(?:-line)?\s*:[^;:]{0,120}line-through/i;
/** Признак реального смыслового форматирования в уже очищенном HTML из `body` (без `<head><style>`). */
const MEANINGFUL_RICH_TAG_RE =
  /<(?:strong|b|em|i|u|s|del|code|pre|blockquote|mark|h[1-6]|ul|ol)(?:[\s>]|$)|<a\s+href=|<span\s+data-rt-color=/iu;
/** Нумерованный маркер внутри Word `mso-list:Ignore` (`10.`, `1)`, `а)`, `a.`). */
const WORD_ORDERED_MARKER_RE = /^(?:\d{1,9}|[a-zа-яё])[.)]$/iu;
/** Невидимые мусорные символы из Word / Google Docs / Outlook (BOM, ZWSP, soft hyphen). */
const INVISIBLE_CLIPBOARD_CHARS_RE = /[\uFEFF\u200B\u00AD]/gu;

/** Убирает невидимые мусорные символы Word/Google Docs и нормализует `\u00A0` в обычный пробел. */
export function cleanClipboardPlainText(raw: string): string {
  if (!raw) return '';
  return raw.replace(INVISIBLE_CLIPBOARD_CHARS_RE, '').replace(/\u00A0/gu, ' ');
}

/**
 * Линейно (за O(N), без ReDoS) удаляет стандартные условные HTML-комментарии Microsoft Office
 * (`<!--[if ...]>...<![endif]-->`), не затрагивая downlevel-revealed `<![if !supportLists]>`,
 * внутри которых лежит видимый маркер списка Word Desktop.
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
    const endTag = '<![endif]-->';
    const end = html.indexOf(endTag, start + 7);
    if (end === -1) {
      // Незакрытый комментарий — обрываем до конца стандартного `-->` или конца строки.
      const close = html.indexOf('-->', start + 7);
      pos = close === -1 ? html.length : close + 3;
      continue;
    }
    pos = end + endTag.length;
  }
  return out;
}

/** Нормализует артефакты Microsoft Word / Google Docs / ONLYOFFICE на уровне `body` DOM. */
function normalizeOfficeMarkup(root: Element, doc: Document): void {
  // 1. Удаляем пустые `<o:p>&nbsp;</o:p>` и разворачиваем непустые.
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

  // 2. Нормализуем маркеры списков Word Desktop (`<span style="mso-list:Ignore">·&nbsp;&nbsp;</span>`)
  //    в аккуратный текстовый префикс (`- ` или `10. `) без 8 неразрывных пробелов и глифов Symbol.
  for (const span of Array.from(root.querySelectorAll('span[style]'))) {
    const style = span.getAttribute('style') ?? '';
    if (!/mso-list\s*:\s*ignore/i.test(style)) continue;
    const rawMarker = cleanClipboardPlainText(span.textContent ?? '').trim();
    const prefix = WORD_ORDERED_MARKER_RE.test(rawMarker) ? `${rawMarker} ` : '- ';
    span.replaceWith(doc.createTextNode(prefix));
  }

  // 3. Очищаем невидимые мусорные символы и `\u00A0` в текстовых узлах вне `<code>`/`<pre>`.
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

    if ((tag === 'B' || tag === 'STRONG') && /font-weight\s*:\s*(?:normal|[1-5]00)/i.test(style)) {
      const parent = el.parentNode;
      if (!parent) continue;
      while (el.firstChild) parent.insertBefore(el.firstChild, el);
      parent.removeChild(el);
      continue;
    }

    if (tag === 'B' || tag === 'STRONG') continue;
    const isBold = /font-weight\s*:\s*(?:bold|[6-9]00)/i.test(style);
    const isItalic = /font-style\s*:\s*italic/i.test(style);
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

/** Разбирает внешний HTML через `DOMParser` и применяет единую нормализацию Office/Docs/стилей. */
function parseAndNormalizeExternalHtml(html: string): Document | null {
  if (!html || html.length > MAX_EXTERNAL_HTML_CHARS) return null;
  const cleanedRaw = stripOfficeConditionalComments(html);
  const parsed = new DOMParser().parseFromString(cleanedRaw, 'text/html');
  normalizeOfficeMarkup(parsed.body, parsed);
  normalizeExternalInlineStyles(parsed.body, parsed);
  return parsed;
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
  /** Извлечённый чистый текст (резерв, если в буфере обмена не было `text/plain`). */
  plainFallback: string;
}

/** За один проход `DOMParser` очищает внешний HTML и определяет, есть ли в нём реальное форматирование. */
export function analyzeExternalHtml(html: string): AnalyzedExternalHtml {
  const parsed = parseAndNormalizeExternalHtml(html);
  if (!parsed) return { sanitized: null, hasFormatting: false, plainFallback: '' };
  const sanitized = sanitizeClipboardHtml(parsed.body);
  const plainFallback = cleanClipboardPlainText(extractPlainFromDom(parsed.body));
  return {
    sanitized,
    hasFormatting: hasMeaningfulRichHtml(sanitized),
    plainFallback,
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

/** За один проход `DOMParser` получает оба представления внешнего списка:
 *  очищенный исходник со списками (`originalListHtml`) и развёрнутые строки (`flattened`). */
export function normalizeExternalListHtml(html: string): {
  flattened: string | null;
  originalListHtml: string | null;
} {
  const parsed = parseAndNormalizeExternalHtml(html);
  if (!parsed) return { flattened: null, originalListHtml: null };
  const originalListHtml = sanitizeClipboardHtml(parsed.body);

  const lists = Array.from(parsed.body.querySelectorAll('ul, ol')).filter(
    (el) => !el.parentElement?.closest('ul, ol'),
  );
  for (const listEl of lists) {
    const replacement = flattenListElement(listEl, parsed, 0);
    listEl.parentNode?.replaceChild(replacement, listEl);
  }
  return { flattened: sanitizeClipboardHtml(parsed.body), originalListHtml };
}
