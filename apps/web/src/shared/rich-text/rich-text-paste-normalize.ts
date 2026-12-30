/**
 * Нормализация внешнего HTML (Word / Google Docs / браузер) при вставке в редакторы Nodus (#2042):
 * снимает ложную жирность Google Docs, преобразует inline-стили в семантические теги и
 * безопасно разворачивает внешние `<ul>`/`<ol>` в плоские абзацы с сохранением нумерации `start`
 * и всего внутреннего форматирования (`strong`, `em`, `u`, `s`, `a`, `code`).
 */
import { sanitizeClipboardHtml } from './rich-text-clipboard.js';

/** Текст пункта уже начинается с нумерации (`10. ` / `1) `) или маркера (`- `, `• `). */
const EXISTING_ORDERED_PREFIX_RE = /^\s*\d{1,9}[.)]\s/u;
const EXISTING_BULLET_PREFIX_RE = /^\s*(?:[-*+•–—])\s/u;
/** Предельная глубина рекурсии при развороте вложенных списков и верхний порог внешнего HTML. */
const MAX_LIST_DEPTH = 8;
export const MAX_EXTERNAL_HTML_CHARS = 256_000;
const INLINE_UNDERLINE_RE = /text-decoration(?:-line)?\s*:[^;:]{0,120}underline/i;
const INLINE_STRIKE_RE = /text-decoration(?:-line)?\s*:[^;:]{0,120}line-through/i;

/** Нормализует инлайн-стили Word / Google Docs в семантические HTML-теги до allowlist-санитайза. */
function normalizeExternalInlineStyles(root: Element, doc: Document): void {
  const elements = Array.from(root.querySelectorAll('b, strong, span'));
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

    if (tag !== 'SPAN') continue;
    const isBold = /font-weight\s*:\s*(?:bold|[6-9]00)/i.test(style);
    const isItalic = /font-style\s*:\s*italic/i.test(style);
    const isUnderline = INLINE_UNDERLINE_RE.test(style);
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

/** Очищает внешний HTML (Word/Google Docs/браузер) и возвращает безопасный HTML без чужих стилей. */
export function sanitizeExternalHtml(html: string): string | null {
  if (!html || html.length > MAX_EXTERNAL_HTML_CHARS) return null;
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  normalizeExternalInlineStyles(parsed.body, parsed);
  return sanitizeClipboardHtml(parsed.body);
}

/** Разворачивает внешние HTML-списки (`<ul>`/`<ol>`) в обычные абзацы-строки с сохранением
 *  номеров `start` и всего инлайн-форматирования (`strong`/`em`/`u`/`s`/`a`/`code`) (#2042). */
export function flattenExternalHtmlLists(html: string): string | null {
  return normalizeExternalListHtml(html).flattened;
}

/** За один проход `DOMParser` + `normalizeExternalInlineStyles` получает оба представления
 *  внешнего списка: очищенный исходник со списками (`originalListHtml`) и развёрнутые строки (`flattened`). */
export function normalizeExternalListHtml(html: string): {
  flattened: string | null;
  originalListHtml: string | null;
} {
  if (!html || html.length > MAX_EXTERNAL_HTML_CHARS) {
    return { flattened: null, originalListHtml: null };
  }
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  normalizeExternalInlineStyles(parsed.body, parsed);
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
