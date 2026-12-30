/**
 * Единое ядро безопасного двухканального копирования форматированного текста Nodus (#1699, #2042).
 *
 * При копировании из любого просмотрщика (`RichTextView`, `AssistantMarkdown`, `KbMarkdownView`,
 * меню сообщений и мультивыбора) в буфер обмена параллельно пишутся два представления:
 * - `text/plain` — чистый человекочитаемый текст без Markdown-символов и экранирующих слэшей;
 * - `text/html` — очищенная по строгому allowlist HTML-разметка с невидимой меткой
 *   `data-nodus-rich="1"`, по которой редакторы Nodus отличают родной контент от внешнего.
 */
import type { ClipboardEvent as ReactClipboardEvent } from 'react';
import { isRichTextColor, stripRichTextKeepLines } from '@nodus/contracts';

/** Служебный атрибут-метка родного форматированного HTML из Nodus (игнорируется внешними ОС/редакторами). */
export const NODUS_CLIPBOARD_MARKER_ATTR = 'data-nodus-rich';

/** Признак родного буфера Nodus: срез редактора ProseMirror (`data-pm-slice`) или наш маркер (`data-nodus-rich`). */
const NODUS_CLIPBOARD_HTML_RE = /(?:data-pm-slice|data-nodus-rich)/iu;

/** Разрешённые теги в `text/html` буфера обмена (совпадают с RichTextView и Tiptap). */
const SAFE_CLIPBOARD_TAGS = new Set(
  'P BR STRONG B EM I U S DEL CODE PRE BLOCKQUOTE UL OL LI H1 H2 H3 H4 H5 H6 A SPAN MARK HR TABLE THEAD TBODY TR TH TD'.split(
    ' ',
  ),
);

/** Теги, содержимое которых целиком отбрасывается при санитайзе HTML буфера. */
const DROPPED_CLIPBOARD_TAGS = new Set(
  'SCRIPT STYLE SVG IMG BUTTON INPUT TEXTAREA SELECT IFRAME OBJECT EMBED'.split(' '),
);

/** Строгий белый список допустимых URL-схем для `<a href>` в буфере обмена. */
const SAFE_HREF_RE = /^(?:https?:\/\/|mailto:|tel:|\/(?![/\\]|%5c|%2f)|\?cards=|#)/i;
/** Пределы обхода DOM при санитайзе HTML (защита от переполнения стека и зависания на больших документах). */
const MAX_CLIPBOARD_DOM_DEPTH = 48;
const MAX_CLIPBOARD_DOM_NODES = 20_000;

/** Блочные теги, на границе которых при извлечении plain-текста из фрагмента нужен перенос строки. */
const BLOCK_TEXT_TAGS = new Set('P DIV LI BLOCKQUOTE H1 H2 H3 H4 H5 H6 TR PRE HR'.split(' '));

/** Полезная нагрузка для записи в системный буфер обмена. */
export interface ClipboardPayload {
  /** Чистый человекочитаемый текст (без Markdown-артефактов и экранирующих слэшей). */
  plain: string;
  /** Опциональная безопасная HTML-разметка для сохранения форматирования при вставке. */
  html: string | null;
}

/** Проверяет наличие управляющих ASCII-символов (в т. ч. `\t`, `\n`, `\r`), которые WHATWG URL вырезает. */
function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/** Единая проверка безопасности `href` для буфера обмена и Markdown-вставки (отсекает
 *  управляющие ASCII-символы, `javascript:`, `file:///`, protocol-relative и `/%5c`/`/%2f`). */
export function isSafeClipboardHref(raw: string): boolean {
  const trimmed = raw.trim();
  return Boolean(trimmed) && !hasControlChars(trimmed) && SAFE_HREF_RE.test(trimmed);
}

/** Проверяет, создан ли HTML буфера обмена внутри Nodus (редактором Tiptap или просмотрщиком). */
export function isNodusClipboardHtml(html: string): boolean {
  return Boolean(html) && NODUS_CLIPBOARD_HTML_RE.test(html);
}

/** Признак блочных HTML-тегов (для выбора `<div>` vs `<span>` обёртки маркера). */
const BLOCK_HTML_TAG_RE = /<(?:p|ul|ol|li|blockquote|pre|table|h[1-6]|hr|div)[\s>]/iu;

/** Оборачивает очищенный HTML в невидимый контейнер с меткой `data-nodus-rich="1"` (идемпотентно).
 *  Для чисто инлайн-фрагментов используется `<span>`, чтобы вставка в середину абзаца не рвала строку. */
export function wrapNodusClipboardHtml(html: string): string {
  const trimmed = html.trim();
  if (!trimmed) return '';
  if (isNodusClipboardHtml(trimmed)) return trimmed;
  const tag = BLOCK_HTML_TAG_RE.test(trimmed) ? 'div' : 'span';
  return `<${tag} ${NODUS_CLIPBOARD_MARKER_ATTR}="1">${trimmed}</${tag}>`;
}

/** Рекурсивно очищает клонированное поддерево DOM для безопасной записи в `text/html`
 *  с потолком глубины и числа узлов (защита от DoS/переполнения стека на внешнем HTML). */
function cleanNodeForClipboard(
  node: Node,
  targetDoc: Document,
  depth: number,
  budget: { remaining: number },
): Node | null {
  if (budget.remaining <= 0) return null;
  budget.remaining -= 1;

  if (node.nodeType === Node.TEXT_NODE) {
    return targetDoc.createTextNode(node.textContent ?? '');
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return null;
  if (depth > MAX_CLIPBOARD_DOM_DEPTH) {
    return targetDoc.createTextNode(node.textContent ?? '');
  }

  const el = node as Element;
  const tag = el.tagName.toUpperCase();
  if (tag === 'BUTTON' && el.getAttribute('data-slot') === 'mention-chip') {
    const span = targetDoc.createElement('span');
    span.textContent = el.textContent ?? '';
    return span;
  }
  if (DROPPED_CLIPBOARD_TAGS.has(tag)) return null;

  if (!SAFE_CLIPBOARD_TAGS.has(tag)) {
    const fragment = targetDoc.createDocumentFragment();
    for (const child of el.childNodes) {
      if (budget.remaining <= 0) break;
      const cleaned = cleanNodeForClipboard(child, targetDoc, depth + 1, budget);
      if (cleaned) fragment.appendChild(cleaned);
    }
    return fragment;
  }

  const out = targetDoc.createElement(tag.toLowerCase());
  if (tag === 'A') {
    const href = el.getAttribute('href')?.trim() ?? '';
    if (isSafeClipboardHref(href)) {
      out.setAttribute('href', href);
    }
  } else if (tag === 'SPAN') {
    const color = el.getAttribute('data-rt-color');
    if (color && isRichTextColor(color)) {
      out.setAttribute('data-rt-color', color);
    }
  } else if (tag === 'MARK') {
    const bg = el.getAttribute('data-rt-bg');
    if (bg && isRichTextColor(bg)) {
      out.setAttribute('data-rt-bg', bg);
    }
  } else if (tag === 'U' && el.hasAttribute('data-rt-u')) {
    out.setAttribute('data-rt-u', '');
  } else if (tag === 'OL') {
    const startRaw = el.getAttribute('start')?.trim() ?? '';
    if (/^\d{1,6}$/.test(startRaw) && startRaw !== '1') {
      out.setAttribute('start', startRaw);
    }
  }

  for (const child of el.childNodes) {
    if (budget.remaining <= 0) break;
    const cleaned = cleanNodeForClipboard(child, targetDoc, depth + 1, budget);
    if (cleaned) out.appendChild(cleaned);
  }
  return out;
}

/** Возвращает безопасный HTML из узла или DocumentFragment (либо null, если разметки нет). */
export function sanitizeClipboardHtml(source: Node): string | null {
  const wrapper = document.createElement('div');
  const budget = { remaining: MAX_CLIPBOARD_DOM_NODES };
  if (source.nodeType === Node.ELEMENT_NODE || source.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
    for (const child of source.childNodes) {
      if (budget.remaining <= 0) break;
      const cleaned = cleanNodeForClipboard(child, document, 0, budget);
      if (cleaned) wrapper.appendChild(cleaned);
    }
  } else {
    return null;
  }
  const html = wrapper.innerHTML.trim();
  return html.length > 0 ? html : null;
}

/** Оборачивает клонированный фрагмент выделения в инлайн-теги форматирования предков
 *  внутри `host` (например, если выделено слово внутри `<strong>` или `{c:red}`). */
export function wrapWithInlineAncestors(
  fragment: DocumentFragment,
  commonAncestor: Node,
  host: Element,
): Node {
  const inlineTags = new Set(['STRONG', 'B', 'EM', 'I', 'U', 'S', 'DEL', 'CODE', 'MARK', 'A']);
  let current: Node = fragment;
  let cursor: Node | null = commonAncestor;
  while (cursor && cursor !== host) {
    if (cursor.nodeType === Node.ELEMENT_NODE) {
      const el = cursor as Element;
      const tag = el.tagName.toUpperCase();
      const isColorSpan = tag === 'SPAN' && el.hasAttribute('data-rt-color');
      if (inlineTags.has(tag) || isColorSpan) {
        const clone = el.cloneNode(false) as Element;
        clone.appendChild(current);
        current = clone;
      }
    }
    cursor = cursor.parentNode;
  }
  if (current.nodeType === Node.ELEMENT_NODE) {
    const wrapper = document.createDocumentFragment();
    wrapper.appendChild(current);
    return wrapper;
  }
  return current;
}

/** Извлекает отображаемый текст из DOM-узла с сохранением переносов строк (в браузере
 *  используется `innerText`, в jsdom — `textContent`). */
export function extractPlainFromDom(element: Element): string {
  const maybeInner = (element as HTMLElement).innerText;
  const raw =
    typeof maybeInner === 'string' && maybeInner.length > 0 ? maybeInner : element.textContent;
  return (raw ?? '').trim();
}

/** Извлекает текст из `DocumentFragment` с сохранением переносов строк на `<br>` и блочных тегах. */
export function extractPlainFromFragment(fragment: DocumentFragment): string {
  const parts: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      parts.push(node.textContent ?? '');
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const tag = (node as Element).tagName.toUpperCase();
    if (tag === 'BR') {
      parts.push('\n');
      return;
    }
    const isBlock = BLOCK_TEXT_TAGS.has(tag);
    if (isBlock && parts.length > 0 && !parts[parts.length - 1]!.endsWith('\n')) {
      parts.push('\n');
    }
    for (const child of Array.from(node.childNodes)) {
      walk(child);
    }
    if (isBlock && parts.length > 0 && !parts[parts.length - 1]!.endsWith('\n')) {
      parts.push('\n');
    }
  };
  for (const child of Array.from(fragment.childNodes)) {
    walk(child);
  }
  return parts
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Формирует полезную нагрузку копирования из произвольного DOM-контейнера с рендером Markdown
 *  (ответы ИИ-ассистента, карточки): приоритет у выделения внутри контейнера, затем живого DOM. */
export function copyPayloadFromContainer(
  container: Element | null,
  fallbackMarkdown: string,
  hostSelector?: string,
): ClipboardPayload {
  // При заданном `hostSelector` НЕ откатываемся на весь `container`, чтобы не захватить
  // `sr-only`-автора и служебную мету времени соседних пузырей (ревью #2042).
  const host = hostSelector ? (container?.querySelector(hostSelector) ?? null) : container;
  if (host) {
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.rangeCount > 0) {
      const range = selection.getRangeAt(0);
      if (host.contains(range.startContainer) && host.contains(range.endContainer)) {
        const plain = selection.toString().trim();
        if (plain.length > 0) {
          const wrapped = wrapWithInlineAncestors(
            range.cloneContents(),
            range.commonAncestorContainer,
            host,
          );
          return { plain, html: sanitizeClipboardHtml(wrapped) };
        }
      }
    }
    const plain = extractPlainFromDom(host);
    if (plain.length > 0) {
      return { plain, html: sanitizeClipboardHtml(host) };
    }
  }
  return { plain: stripRichTextKeepLines(fallbackMarkdown), html: null };
}

/** Обработчик `onCopy` для `RichTextView`, `AssistantMarkdown` и `KbMarkdownView`:
 *  при обычном `Ctrl+C` выделением мышкой кладёт в буфер чистый `text/plain` и очищенный
 *  `text/html` с меткой `data-nodus-rich="1"`, чтобы редакторы Nodus сохраняли все стили и списки. */
export function handleRichTextCopy(
  event: ClipboardEvent | ReactClipboardEvent<HTMLElement>,
  host: Element | null,
): void {
  if (!host || !event.clipboardData) return;
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
  const range = selection.getRangeAt(0);
  if (!host.contains(range.startContainer) || !host.contains(range.endContainer)) return;

  const plain = selection.toString();
  if (!plain.trim()) return;
  const wrapped = wrapWithInlineAncestors(
    range.cloneContents(),
    range.commonAncestorContainer,
    host,
  );
  const sanitized = sanitizeClipboardHtml(wrapped);
  if (!sanitized) return;

  event.preventDefault();
  event.clipboardData.setData('text/plain', plain);
  event.clipboardData.setData('text/html', wrapNodusClipboardHtml(sanitized));
}

/** Резервная запись обычного текста через `navigator.clipboard.writeText` или `execCommand`. */
async function writePlainFallback(plain: string): Promise<void> {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    await navigator.clipboard.writeText(plain);
    return;
  }
  const area = document.createElement('textarea');
  area.value = plain;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  try {
    area.select();
    const ok = document.execCommand('copy');
    if (!ok) {
      throw new Error('execCommand copy failed');
    }
  } finally {
    area.remove();
  }
}

/** Записывает `plain` (и при наличии безопасного `html` — `ClipboardItem` с обеими версиями
 *  и меткой `data-nodus-rich="1"`) в системный буфер обмена с откатом на `writeText`/`execCommand`. */
export async function writeClipboardPayload(payload: ClipboardPayload): Promise<void> {
  if (
    payload.html &&
    typeof ClipboardItem === 'function' &&
    navigator.clipboard &&
    typeof navigator.clipboard.write === 'function'
  ) {
    try {
      const markedHtml = wrapNodusClipboardHtml(payload.html);
      const item = new ClipboardItem({
        'text/plain': new Blob([payload.plain], { type: 'text/plain' }),
        'text/html': new Blob([markedHtml], { type: 'text/html' }),
      });
      await navigator.clipboard.write([item]);
      return;
    } catch {
      // Переходим на запись обычного текста ниже (старые браузеры / HTTP-контуры).
    }
  }
  await writePlainFallback(payload.plain);
}
