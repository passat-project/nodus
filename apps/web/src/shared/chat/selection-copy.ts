/**
 * Ленивый модуль копирования выделенных сообщений в режиме мультивыбора (#176, #1699, #2042).
 * Загружается динамически по `Ctrl+C` в мультивыборе, не раздувая стартовый чанк SPA.
 */
import type { ChatMessage } from '@nodus/contracts';
import { stripMentionTokens, stripRichTextKeepLines, ui } from '@nodus/contracts';
import { toast } from 'sonner';

import { withoutPatronymic } from '../lib/format.js';
import { sanitizeClipboardHtml, writeClipboardPayload } from './message-clipboard.js';

/** Собирает безопасный HTML для мультивыбора сообщений, сохраняя форматирование
 *  видимых в DOM `markdown`-сообщений (#2042). */
function buildSelectedMessagesHtml(messages: ChatMessage[]): string | null {
  if (!messages.some((m) => m.textFormat === 'markdown')) return null;
  const wrapper = document.createElement('div');
  let hasRichDom = false;

  for (const m of messages) {
    const authorName = withoutPatronymic(m.author.displayName);
    const escapedId =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(m.id)
        : m.id.replace(/["\\]/g, '\\$&');
    const domHost =
      m.textFormat === 'markdown'
        ? document.querySelector(`[data-chat-message="${escapedId}"] [data-slot="message-text"]`)
        : null;
    const richHtml = domHost ? sanitizeClipboardHtml(domHost) : null;
    if (richHtml) {
      hasRichDom = true;
      const header = document.createElement('p');
      const strong = document.createElement('strong');
      strong.textContent = `${authorName}:`;
      header.appendChild(strong);
      wrapper.appendChild(header);

      const body = document.createElement('div');
      body.innerHTML = richHtml;
      while (body.firstChild) {
        wrapper.appendChild(body.firstChild);
      }
      continue;
    }

    const p = document.createElement('p');
    const strong = document.createElement('strong');
    strong.textContent = `${authorName}: `;
    p.appendChild(strong);
    const bodyText =
      m.textFormat === 'markdown' ? stripRichTextKeepLines(m.text) : stripMentionTokens(m.text);
    const lines = bodyText.split('\n');
    lines.forEach((line, idx) => {
      if (idx > 0) p.appendChild(document.createElement('br'));
      p.appendChild(document.createTextNode(line));
    });
    wrapper.appendChild(p);
  }

  return hasRichDom ? wrapper.innerHTML : null;
}

/** Асинхронно копирует выделенные сообщения в формате «Автор: текст» с параллельным
 *  сохранением безопасного HTML для видимых `markdown`-сообщений. */
export async function copyMessagesAsTextAsync(messages: ChatMessage[]): Promise<void> {
  const text = messages
    .map((m) => {
      const body =
        m.textFormat === 'markdown' ? stripRichTextKeepLines(m.text) : stripMentionTokens(m.text);
      return `${withoutPatronymic(m.author.displayName)}: ${body}`;
    })
    .join('\n');
  const html = buildSelectedMessagesHtml(messages);
  try {
    await writeClipboardPayload({ plain: text, html });
    toast.success(ui.chat.copied);
  } catch {
    toast.error(ui.common.copyError);
  }
}
