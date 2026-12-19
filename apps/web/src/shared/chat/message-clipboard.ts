import {
  isRichTextColor,
  stripMentionTokens,
  stripRichTextKeepLines,
  type MessageTextFormat,
} from '@nodus/contracts';

/** Селектор хоста основного текста сообщения внутри контейнера. */
const MESSAGE_TEXT_SELECTOR = '[data-slot="message-text"]';

/** Разрешённые теги в `text/html` буфера обмена (совпадают с RichTextView и TipTap). */
const SAFE_CLIPBOARD_TAGS = new Set([
  'P',
  'BR',
  'STRONG',
  'B',
  'EM',
  'I',
  'U',
  'S',
  'DEL',
  'CODE',
  'PRE',
  'BLOCKQUOTE',
  'UL',
  'OL',
  'LI',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'A',
  'SPAN',
  'MARK',
  'HR',
  'TABLE',
  'THEAD',
  'TBODY',
  'TR',
  'TH',
  'TD',
]);

/** Теги, содержимое которых целиком отбрасывается при санитайзе HTML буфера. */
const DROPPED_CLIPBOARD_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'SVG',
  'IMG',
  'BUTTON',
  'INPUT',
  'TEXTAREA',
  'SELECT',
  'IFRAME',
  'OBJECT',
  'EMBED',
]);

/** Строгий белый список допустимых URL-схем для `<a href>` в буфере обмена. */
const SAFE_HREF_RE = /^(?:https?:\/\/|mailto:|tel:|\/(?![/\\]|%5c|%2f)|\?cards=|#)/i;

/** Полезная нагрузка для записи в системный буфер обмена. */
export interface ClipboardPayload {
  /** Чистый человекочитаемый текст (без Markdown-артефактов и экранирующих слэшей). */
  plain: string;
  /** Опциональная безопасная HTML-разметка для сохранения форматирования при вставке. */
  html: string | null;
}

/** Рекурсивно очищает клонированное поддерево DOM для безопасной записи в `text/html`. */
function cleanNodeForClipboard(node: Node, targetDoc: Document): Node | null {
  if (node.nodeType === Node.TEXT_NODE) {
    return targetDoc.createTextNode(node.textContent ?? '');
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return null;

  const el = node as Element;
  const tag = el.tagName.toUpperCase();
  if (DROPPED_CLIPBOARD_TAGS.has(tag)) return null;

  if (!SAFE_CLIPBOARD_TAGS.has(tag)) {
    // Разворачиваем обёртки вне белого списка, сохраняя безопасных потомков.
    const fragment = targetDoc.createDocumentFragment();
    for (const child of el.childNodes) {
      const cleaned = cleanNodeForClipboard(child, targetDoc);
      if (cleaned) fragment.appendChild(cleaned);
    }
    return fragment;
  }

  const out = targetDoc.createElement(tag.toLowerCase());
  if (tag === 'A') {
    const href = el.getAttribute('href')?.trim() ?? '';
    if (SAFE_HREF_RE.test(href)) {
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
  }

  for (const child of el.childNodes) {
    const cleaned = cleanNodeForClipboard(child, targetDoc);
    if (cleaned) out.appendChild(cleaned);
  }
  return out;
}

/** Возвращает безопасный HTML из узла или DocumentFragment (либо null, если разметки нет). */
export function sanitizeClipboardHtml(source: Node): string | null {
  const wrapper = document.createElement('div');
  if (source.nodeType === Node.ELEMENT_NODE) {
    for (const child of source.childNodes) {
      const cleaned = cleanNodeForClipboard(child, document);
      if (cleaned) wrapper.appendChild(cleaned);
    }
  } else if (source.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
    for (const child of source.childNodes) {
      const cleaned = cleanNodeForClipboard(child, document);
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

/** Формирует полезную нагрузку копирования целого сообщения (#1699):
 *  сначала из живого DOM `[data-slot="message-text"]` (чистый текст + HTML при markdown),
 *  а если DOM-узла нет — чистит исходный текст через `stripRichTextKeepLines`. */
export function copyPayloadFromMessage(
  container: Element | null,
  message: { text: string; textFormat?: MessageTextFormat },
): ClipboardPayload {
  const host = container?.querySelector(MESSAGE_TEXT_SELECTOR) ?? null;
  if (host) {
    const plain = extractPlainFromDom(host);
    if (plain.length > 0) {
      const html = message.textFormat === 'markdown' ? sanitizeClipboardHtml(host) : null;
      return { plain, html };
    }
  }
  const plain =
    message.textFormat === 'markdown'
      ? stripRichTextKeepLines(message.text)
      : stripMentionTokens(message.text);
  return { plain, html: null };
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
  area.select();
  const ok = document.execCommand('copy');
  document.body.removeChild(area);
  if (!ok) {
    throw new Error('execCommand copy failed');
  }
}

/** Записывает `plain` (и при наличии безопасного `html` — `ClipboardItem` с обеими версиями)
 *  в системный буфер обмена с автоматическим откатом на `writeText`/`execCommand`. */
export async function writeClipboardPayload(payload: ClipboardPayload): Promise<void> {
  if (
    payload.html &&
    typeof ClipboardItem === 'function' &&
    navigator.clipboard &&
    typeof navigator.clipboard.write === 'function'
  ) {
    try {
      const item = new ClipboardItem({
        'text/plain': new Blob([payload.plain], { type: 'text/plain' }),
        'text/html': new Blob([payload.html], { type: 'text/html' }),
      });
      await navigator.clipboard.write([item]);
      return;
    } catch {
      // Переходим на запись обычного текста ниже (старые браузеры / HTTP-контуры).
    }
  }
  await writePlainFallback(payload.plain);
}
