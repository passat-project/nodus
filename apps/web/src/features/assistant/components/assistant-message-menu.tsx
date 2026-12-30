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
} from '../../../shared/rich-text/rich-text-clipboard.js';

/** Селектор отрендеренного Markdown-ответа ассистента внутри пузыря. */
const ASSISTANT_MARKDOWN_SELECTOR = '[data-slot="assistant-markdown"]';

/**
 * Контекстные команды на пузырях ассистента (#897, #2042):
 * «Копировать» кладёт в системный буфер чистый текст без Markdown-символов в `text/plain`
 * и очищенную HTML-разметку с меткой `data-nodus-rich="1"` в `text/html` — ответ ИИ
 * вставляется форматированным (жирный, списки, таблицы, ссылки) в чат, задачу и Word.
 */
export function AssistantMessageMenu({
  message,
  children,
}: {
  message: ChatMessage;
  children: ReactNode;
}) {
  const triggerRef = useRef<HTMLSpanElement>(null);

  /** Копирует выделенный фрагмент или весь ответ ИИ в двухканальный буфер обмена. */
  function copy() {
    const payload = copyPayloadFromContainer(
      triggerRef.current,
      message.text,
      ASSISTANT_MARKDOWN_SELECTOR,
    );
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
