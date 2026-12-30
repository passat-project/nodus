import type { ChatMessage, ConversationListItem, MessageAttachment } from '@nodus/contracts';
import {
  formatSystemBlockText,
  stripMentionTokens,
  stripRichTextToPlain,
  ui,
} from '@nodus/contracts';

import { useAuthStore } from '../../../shared/auth-store.js';
import { InlineEntityText } from '../../../shared/chat/message-text.js';
import { buildTypingLabel } from '../../../shared/chat/typing-label.js';
import { withoutPatronymic } from '../../../shared/lib/format.js';
import { useTypingStore } from '../../../shared/socket/typing-store.js';

/** Подписи превью вложений в списке бесед по типу файла. */
const ATTACH_PREVIEW: Record<string, string> = {
  image: ui.chat.quotePhoto,
  video: ui.chat.quoteVideo,
  voice: ui.chat.voice,
  sticker: ui.chat.stickerPreview,
};

/** Бюджет имени файла в превью: 2 строки списка чатов и 1 строка строк проектов/задач. */
const FILE_NAME_LIMIT_MULTILINE = 56;
const FILE_NAME_LIMIT_SINGLE_LINE = 22;

/** Сегментатор графем с кэшем (как в `composer-sticker-suggest.ts`); без Intl — по кодовым точкам. */
let cachedGraphemeSegmenter: Intl.Segmenter | null | undefined;

function splitGraphemes(text: string): string[] {
  if (cachedGraphemeSegmenter === undefined) {
    cachedGraphemeSegmenter =
      typeof Intl !== 'undefined' && 'Segmenter' in Intl
        ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
        : null;
  }
  if (cachedGraphemeSegmenter) {
    return [...cachedGraphemeSegmenter.segment(text)].map((item) => item.segment);
  }
  return [...text];
}

/**
 * Сокращение длинного имени файла для превью списка (#2034): середина имени
 * сворачивается в «…», расширение в конце остаётся видимым — иначе CSS-обрезка
 * прячет именно расширение. Режем по графемам, чтобы не рвать эмодзи/комбайны.
 */
export function shortenFileNameForPreview(name: string, maxLength: number): string {
  if (splitGraphemes(name).length <= maxLength) return name;
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot) : '';
  const base = dot > 0 ? name.slice(0, dot) : name;
  const budget = maxLength - splitGraphemes(ext).length - 1; // -1 графема на «…»
  if (budget < 2) return name;
  const baseUnits = splitGraphemes(base);
  const head = Math.ceil(budget / 2);
  const tail = budget - head;
  return `${baseUnits.slice(0, head).join('')}…${tail > 0 ? baseUnits.slice(-tail).join('') : ''}${ext}`;
}

/** Превью вложения без подписи: для обычного файла — «Файл: имя.расширение» (#2034). */
function attachmentPreview(attachment: MessageAttachment | undefined, singleLine: boolean): string {
  if (!attachment) return '';
  const byKind = ATTACH_PREVIEW[attachment.kind];
  if (byKind) return byKind;
  if (attachment.kind === 'file' && attachment.name) {
    const limit = singleLine ? FILE_NAME_LIMIT_SINGLE_LINE : FILE_NAME_LIMIT_MULTILINE;
    return ui.chat.quoteFileNamed(shortenFileNameForPreview(attachment.name, limit));
  }
  return ui.chat.quoteFile;
}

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
  const attachFallback = attachmentPreview(last?.attachments[0], singleLine);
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
  // Ответ из наблюдаемого треда канала (#1955): помечаем префиксом «Обсуждение · Имя:»
  // в единой грамматике со списком проектов (`project-list.tsx`).
  const isThreadReply = last !== null && last.threadRootId !== null && last.deletedAt === null;
  const threadAuthor = isThreadReply
    ? last.author.id === meId
      ? ui.chat.readByYou
      : withoutPatronymic(last.author.displayName)
    : null;
  return (
    <span
      className={
        singleLine
          ? 'min-w-0 flex-1 truncate text-xs leading-5 text-muted-foreground'
          : 'line-clamp-2 h-[2.7em] break-words text-[13px] leading-[1.35] text-muted-foreground md:h-[2.8em] md:text-xs md:leading-[1.4]'
      }
    >
      {threadAuthor ? (
        <span className="text-foreground/75">
          {ui.chat.discussion} · {threadAuthor}:{' '}
        </span>
      ) : null}
      <InlineEntityText text={text} passive />
    </span>
  );
}
