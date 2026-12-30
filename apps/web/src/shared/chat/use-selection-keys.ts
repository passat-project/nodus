import type { ChatMessage } from '@nodus/contracts';
import { stripMentionTokens, stripRichTextKeepLines, ui } from '@nodus/contracts';
import { useEffect } from 'react';
import { toast } from 'sonner';

import { consumeEscape, isEscapePassthrough } from '../lib/overlay-layers.js';
import { withoutPatronymic } from '../lib/format.js';
import { useDeleteDialog } from './dialog-stores.js';
import { sanitizeClipboardHtml, writeClipboardPayload } from './message-clipboard.js';
import { confirmedIdsOf } from './selection-confirmed.js';
import { useSelectionStore } from './selection-store.js';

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

/** Скопировать выделенные как текст (канон tdesktop «Copy Selected as Text»,
 *  Ctrl+C): строки «Автор: текст» в порядке ленты; упоминания — отображаемым
 *  текстом, для markdown-сообщений снимается разметка и слэши с сохранением
 *  переносов строк, а при наличии DOM параллельно сохраняется безопасный HTML (#176, #1699, #2042). */
export function copyMessagesAsText(messages: ChatMessage[]): void {
  const text = messages
    .map((m) => {
      const body =
        m.textFormat === 'markdown' ? stripRichTextKeepLines(m.text) : stripMentionTokens(m.text);
      return `${withoutPatronymic(m.author.displayName)}: ${body}`;
    })
    .join('\n');
  const html = buildSelectedMessagesHtml(messages);
  void writeClipboardPayload({ plain: text, html })
    .then(() => toast.success(ui.chat.copied))
    .catch(() => toast.error(ui.common.copyError));
}

/**
 * Клавиатура режима мультивыбора (A6, #87): Esc — выход, Delete — удаление
 * (диалог исхода), Ctrl+C — копировать выделенные как текст (только когда
 * нет текстовой селекции — выделение текста важнее, канон composer-focus).
 * Слушатель живёт только пока режим активен в данной ленте (scope).
 * onDelete — нестандартная семантика удаления хоста (#237: окно-источник
 * «Избранного» на карточках Delete трактует как «снять звёзды», не как
 * удаление оригиналов чужих бесед).
 */
export function useSelectionKeys(
  scope: string,
  active: boolean,
  getSelectedMessages: () => ChatMessage[],
  onDelete?: (messages: ChatMessage[]) => void,
): void {
  useEffect(() => {
    if (!active) return;
    function onKeyDown(event: KeyboardEvent) {
      const store = useSelectionStore.getState();
      if (store.scope !== scope) return;
      // Фокус в поле ввода или открытом оверлей-слое (диалог удаления и т.п.)
      // — клавиши принадлежат им: Delete в поиске не должен открывать диалог
      // удаления, Esc диалога не должен снимать селект (баг-находка
      // валидатора 24.09).
      const target = event.target instanceof Element ? event.target : null;
      if (
        target?.closest(
          'input, textarea, [contenteditable="true"], [role="dialog"], [role="menu"], [role="listbox"]',
        )
      ) {
        return;
      }
      if (event.key === 'Escape') {
        // Не снимаем мультивыбор, если верхний слой (например, открытый тред)
        // уже потребил Escape в этом же событии («один Escape = один слой», #2007).
        if (event.defaultPrevented && !isEscapePassthrough(event)) return;
        event.preventDefault();
        consumeEscape(event);
        store.exit();
        return;
      }
      if (event.key === 'Delete') {
        event.preventDefault();
        const messages = getSelectedMessages();
        if (onDelete) {
          onDelete(messages);
          return;
        }
        const conversationId = messages[0]?.conversationId;
        if (conversationId) {
          // Батч-командам — подтверждённые id (летящие темпы #243 не
          // трогаем: сервер их ещё не знает).
          const ids = confirmedIdsOf(messages);
          if (ids.length > 0) useDeleteDialog.getState().ask(conversationId, ids);
        }
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c') {
        const selection = window.getSelection();
        if (selection && !selection.isCollapsed) return; // текстовая селекция важнее
        event.preventDefault();
        copyMessagesAsText(getSelectedMessages());
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [active, scope, getSelectedMessages, onDelete]);
}
