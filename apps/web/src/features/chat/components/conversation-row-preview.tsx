import type { ChatMessage, ConversationListItem } from '@nodus/contracts';
import {
  formatSystemBlockText,
  stripMentionTokens,
  stripRichTextToPlain,
  ui,
} from '@nodus/contracts';

import { useAuthStore } from '../../../shared/auth-store.js';
import { InlineEntityText } from '../../../shared/chat/message-text.js';
import { buildTypingLabel } from '../../../shared/chat/typing-label.js';
import { useTypingStore } from '../../../shared/socket/typing-store.js';

/** Подписи превью вложений в списке бесед по типу файла. */
const ATTACH_PREVIEW: Record<string, string> = {
  image: ui.chat.quotePhoto,
  video: ui.chat.quoteVideo,
  voice: ui.chat.voice,
  sticker: ui.chat.stickerPreview,
};

/** Текстовое превью служебного блока, если `message.text` пустой (переход, действие, системная строка). */
function blockPreviewFallback(message: ChatMessage): string {
  const block = message.block;
  if (message.kind === 'system') {
    return formatSystemBlockText(block?.kind === 'system' ? block : null, message.text);
  }
  if (!block) return '';
  if (block.kind === 'task_transition' || block.kind === 'letter_transition') {
    return `${block.transitionName} · ${block.fromStageName} ${ui.chat.transitionBlock.arrow} ${block.toStageName}`;
  }
  if (block.kind === 'task_action') {
    return `${ui.chat.transitionBlock.action}: ${block.actionName}`;
  }
  if (block.kind === 'task_press') {
    return `${block.transitionName} · ${
      block.state === 'returned' ? ui.chat.pressBlock.returned : ui.chat.pressBlock.submitted
    }`;
  }
  if (block.kind === 'step_message') {
    return block.text;
  }
  return '';
}

/**
 * Превью последней строки беседы в списке чатов.
 * Приоритет отображения: «печатает…» → серверный черновик («Черновик: …») →
 * удалённое сообщение / текст последнего сообщения / превью блока / тип вложения.
 * На мобильной ширине и десктопе текст занимает до 2 строк (канон Bitrix24 / Telegram, #456).
 */
export function ConversationRowPreview({
  conversation,
  singleLine = false,
}: {
  conversation: ConversationListItem;
  /** Компактный однострочный режим без фиксированной высоты в 2 строки (список задач/писем #1510). */
  singleLine?: boolean;
}) {
  const meId = useAuthStore((s) => s.user?.id);
  const typing = useTypingStore((s) => s.entries[conversation.id]);
  const typingLabel = buildTypingLabel(typing, { conversation, meId });
  if (typingLabel !== null) {
    return (
      <span
        className={
          singleLine
            ? 'min-w-0 flex-1 truncate text-xs leading-5 italic text-info'
            : 'h-[2.7em] truncate text-[13px] leading-[1.35] italic text-info md:h-[2.8em] md:text-xs md:leading-[1.4]'
        }
      >
        {typingLabel}
      </span>
    );
  }
  const preview = conversation.draft?.text || '';
  if (preview) {
    return (
      <span
        className={
          singleLine
            ? 'min-w-0 flex-1 truncate text-xs leading-5'
            : 'line-clamp-2 h-[2.7em] break-words text-[13px] leading-[1.35] md:h-[2.8em] md:text-xs md:leading-[1.4]'
        }
      >
        <span className="font-medium text-destructive">{ui.chat.draftLabel}:</span>{' '}
        {stripRichTextToPlain(preview)}
      </span>
    );
  }
  const last = conversation.lastMessage;
  const attachKind = last?.attachments[0]?.kind;
  const attachFallback = attachKind ? (ATTACH_PREVIEW[attachKind] ?? ui.chat.quoteFile) : '';
  const text = !last
    ? ''
    : last.deletedAt
      ? ui.chat.deletedPlaceholder
      : last.kind === 'system'
        ? blockPreviewFallback(last)
        : (last.textFormat === 'markdown'
            ? stripRichTextToPlain(last.text)
            : stripMentionTokens(last.text)) ||
          blockPreviewFallback(last) ||
          attachFallback;
  if (singleLine && !text) return null;
  return (
    <span
      className={
        singleLine
          ? 'min-w-0 flex-1 truncate text-xs leading-5 text-muted-foreground'
          : 'line-clamp-2 h-[2.7em] break-words text-[13px] leading-[1.35] text-muted-foreground md:h-[2.8em] md:text-xs md:leading-[1.4]'
      }
    >
      <InlineEntityText text={text} passive />
    </span>
  );
}
