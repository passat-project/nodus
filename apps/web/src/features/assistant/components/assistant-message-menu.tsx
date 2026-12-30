import { useRef, type ReactNode } from 'react';
import { Copy } from 'lucide-react';
import { toast } from 'sonner';
import { ui, type ChatMessage } from '@nodus/contracts';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@nodus/ui/components/context-menu';

import {
  copyPayloadFromContainer,
  writeClipboardPayload,
  type ClipboardPayload,
} from '../../../shared/rich-text/rich-text-clipboard.js';

/** Селектор отрендеренного Markdown-ответа ассистента внутри пузыря. */
const ASSISTANT_MARKDOWN_SELECTOR = '[data-slot="assistant-markdown"]';
/** Селектор текста вопроса сотрудника в пузыре `ChatMessageItem`. */
const USER_MESSAGE_TEXT_SELECTOR = '[data-slot="message-text"]';

/** Извлекает полезную нагрузку копирования пузыря диалога с ИИ:
 *  - для ответа агента (`[data-slot="assistant-markdown"]`) — чистый `text/plain` + безопасный HTML;
 *  - для вопроса сотрудника (`plain`) — выделенный фрагмент внутри `[data-slot="message-text"]`
 *    либо исходный `message.text` без захвата `sr-only`-автора и метки времени (#2042). */
function resolveAssistantBubblePayload(
  container: Element | null,
  message: ChatMessage,
): ClipboardPayload {
  if (container?.querySelector(ASSISTANT_MARKDOWN_SELECTOR)) {
    return copyPayloadFromContainer(container, message.text, ASSISTANT_MARKDOWN_SELECTOR);
  }
  const userHost = container?.querySelector(USER_MESSAGE_TEXT_SELECTOR) ?? null;
  if (userHost) {
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.rangeCount > 0) {
      const range = selection.getRangeAt(0);
      if (userHost.contains(range.startContainer) && userHost.contains(range.endContainer)) {
        const selected = selection.toString().trim();
        if (selected.length > 0) return { plain: selected, html: null };
      }
    }
  }
  return { plain: message.text, html: null };
}

/**
 * Контекстные команды на пузырях ассистента (#897, #2042):
 * для ответа ИИ «Копировать» кладёт в буфер чистый текст без Markdown-символов в `text/plain`
 * и очищенную HTML-разметку с меткой `data-nodus-rich="1"` в `text/html`; для вопроса
 * сотрудника копирует чистый текст вопроса без служебного `sr-only` и времени.
 */
export function AssistantMessageMenu({
  message,
  children,
}: {
  message: ChatMessage;
  children: ReactNode;
}) {
  const triggerRef = useRef<HTMLSpanElement>(null);

  /** Копирует выделенный фрагмент или сообщение целиком в системный буфер обмена. */
  function copy() {
    const payload = resolveAssistantBubblePayload(triggerRef.current, message);
    void writeClipboardPayload(payload)
      .then(() => toast.success(ui.chat.copied))
      .catch(() => toast.error(ui.common.copyError));
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <span ref={triggerRef} className="block">
          {children}
        </span>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-48">
        <ContextMenuItem onSelect={copy}>
          <Copy className="size-3.5" strokeWidth={1.75} aria-hidden />
          {ui.chat.menu.copy}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
