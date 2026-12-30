/**
 * Чат-адаптер безопасного копирования сообщений в буфер обмена (#1699, #2042).
 * Общее ядро санитайза HTML и двухканальной записи (`text/plain` + `text/html` с меткой
 * `data-nodus-rich="1"`) живёт в `shared/rich-text/rich-text-clipboard.ts`.
 */
import {
  stripMentionTokens,
  stripRichTextKeepLines,
  type MessageTextFormat,
} from '@nodus/contracts';

import {
  extractPlainFromDom,
  sanitizeClipboardHtml,
  type ClipboardPayload,
} from '../rich-text/rich-text-clipboard.js';

export {
  copyPayloadFromContainer,
  extractPlainFromDom,
  extractPlainFromFragment,
  handleRichTextCopy,
  isNodusClipboardHtml,
  NODUS_CLIPBOARD_MARKER_ATTR,
  sanitizeClipboardHtml,
  wrapNodusClipboardHtml,
  wrapWithInlineAncestors,
  writeClipboardPayload,
  type ClipboardPayload,
} from '../rich-text/rich-text-clipboard.js';

/** Селектор хоста основного текста сообщения внутри контейнера. */
const MESSAGE_TEXT_SELECTOR = '[data-slot="message-text"]';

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
