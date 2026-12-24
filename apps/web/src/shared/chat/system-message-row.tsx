import type { ReactNode } from 'react';
import {
  AlertTriangle,
  Archive,
  BadgeCheck,
  CalendarClock,
  CornerDownRight,
  CornerUpLeft,
  Image,
  Info,
  Mail,
  Paperclip,
  Pencil,
  Pin,
  Shield,
  SlidersHorizontal,
  Trash2,
  UserCheck,
  UserMinus,
  UserPlus,
  Users,
  Zap,
} from 'lucide-react';
import {
  formatSystemBlockText,
  isSystemActorMessage,
  stripRichTextToPlain,
  ui,
  type ChatMessage,
  type ReplyPreview,
  type SystemBlock,
} from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { useViewerHost } from '../files/viewer-host.js';
import { JournalBlockFrame } from './journal-block-frame.js';
import { useJumpStore } from './jump-store.js';
import { LinkifiedEntityText } from './message-text.js';
import { SystemResultPreview } from './system-result-preview.js';

/** Иконка системной строки по типу события (чётный размер `0.7rem` = 14px при 1rem=20px). */
function systemEventIcon(block: SystemBlock | null): ReactNode {
  const baseClass = 'size-[0.7rem] shrink-0';
  if (!block || block.event === 'legacy') {
    return <Info className={baseClass} strokeWidth={1.75} aria-hidden />;
  }
  switch (block.event) {
    case 'task_deadline_soon':
      return (
        <CalendarClock className={cn(baseClass, 'text-warning')} strokeWidth={1.75} aria-hidden />
      );
    case 'task_overdue':
      return (
        <AlertTriangle className={cn(baseClass, 'text-warning')} strokeWidth={1.75} aria-hidden />
      );
    case 'chat_members_added':
    case 'company_member_joined':
      return <UserPlus className={baseClass} strokeWidth={1.75} aria-hidden />;
    case 'chat_member_removed':
    case 'chat_member_left':
      return <UserMinus className={baseClass} strokeWidth={1.75} aria-hidden />;
    case 'chat_member_role_changed':
      return <Shield className={baseClass} strokeWidth={1.75} aria-hidden />;
    case 'chat_renamed':
      return <Pencil className={baseClass} strokeWidth={1.75} aria-hidden />;
    case 'chat_avatar_changed':
      return <Image className={baseClass} strokeWidth={1.75} aria-hidden />;
    case 'chat_message_pinned':
      return <Pin className={baseClass} strokeWidth={1.75} aria-hidden />;
    case 'stage_changed':
      return <CornerDownRight className={baseClass} strokeWidth={1.75} aria-hidden />;
    case 'action_pressed':
      return <Zap className={baseClass} strokeWidth={1.75} aria-hidden />;
    case 'fields_changed':
      return <SlidersHorizontal className={baseClass} strokeWidth={1.75} aria-hidden />;
    case 'assignee_changed':
      return <UserCheck className={baseClass} strokeWidth={1.75} aria-hidden />;
    case 'participants_changed':
      return <Users className={baseClass} strokeWidth={1.75} aria-hidden />;
    case 'task_result_set':
      return <BadgeCheck className={baseClass} strokeWidth={1.75} aria-hidden />;
    case 'task_files_changed':
      return block.action === 'removed' ? (
        <Trash2 className={baseClass} strokeWidth={1.75} aria-hidden />
      ) : (
        <Paperclip className={baseClass} strokeWidth={1.75} aria-hidden />
      );
    case 'letter_lifecycle':
    case 'letter_press':
      return <Mail className={baseClass} strokeWidth={1.75} aria-hidden />;
    case 'project_archived':
      return <Archive className={baseClass} strokeWidth={1.75} aria-hidden />;
  }
}

/** Извлекает дополнительную строку причины или комментария, если она есть в блоке. */
function systemBlockNote(block: SystemBlock | null): { label?: string; text: string } | null {
  if (!block) return null;
  if (block.lockReason) {
    return {
      label:
        block.event === 'letter_press'
          ? ui.chat.pressBlock.reason
          : ui.chat.systemMessage.lockReasonLabel,
      text: block.lockReason,
    };
  }
  if (block.comment) {
    return { text: block.comment };
  }
  return null;
}

/** Формирует чистую подсказку (`title`) ссылки «К сообщению» без сырых токенов и висячего `:`. */
function formatReplyTooltip(reply: ReplyPreview | null | undefined): string | undefined {
  if (!reply || reply.deleted || reply.obliterated) return undefined;
  const rawText = reply.quoteText ?? reply.text;
  const cleaned = stripRichTextToPlain(rawText).trim();
  const fallback =
    reply.attachmentKind === 'image'
      ? ui.chat.quotePhoto
      : reply.attachmentKind === 'video'
        ? ui.chat.quoteVideo
        : reply.attachmentKind === 'voice'
          ? ui.chat.voice
          : reply.attachmentKind === 'file'
            ? ui.chat.quoteFile
            : reply.attachmentKind === 'sticker'
              ? ui.chat.stickerPreview
              : '';
  const snippet = cleaned || fallback;
  const author = reply.author?.displayName.trim() || '';
  const combined = author && snippet ? `${author}: ${snippet}` : author || snippet;
  return combined ? combined.slice(0, 160) : undefined;
}

/**
 * Системная строка ленты чата (`kind: 'system'`, #733, #313): единый компактный
 * рендер поверх `JournalBlockFrame` для структурированных событий (задачи,
 * письма, проекты, папки, групповые чаты) и исторических строк Bitrix24
 * (`block === null` или `event === 'legacy'`, отображает готовый `message.text`).
 *
 * Рисуется без аватара на всю ширину ленты: для действий людей имя автора
 * выводится инлайн в начале строки; для событий без человека-автора
 * (`task_overdue`, авто-веха, мигрированные строки «Система Nodus») имя не
 * добавляется.
 */
export function SystemMessageRow({
  message,
  showDate = false,
}: {
  message: ChatMessage;
  /** Показывать короткую дату рядом со временем (внутри многодневной пачки). */
  showDate?: boolean;
}) {
  const viewer = useViewerHost();
  const block = message.block?.kind === 'system' ? message.block : null;
  const systemActor = isSystemActorMessage(message.kind, block, message.author.id);
  const label = formatSystemBlockText(block, message.text);
  const note = systemBlockNote(block);

  // Для события прикрепления файлов задачи — кликабельные имена файлов (#495).
  const isTaskFilesAdded =
    block?.event === 'task_files_changed' &&
    block.action !== 'removed' &&
    Boolean(block.files && block.files.length > 0);
  const taskFilesPrefix =
    block?.files && block.files.length === 1
      ? ui.chat.systemMessage.entity.taskFileAdded
      : ui.chat.systemMessage.entity.taskFilesAdded;

  // Для события закрепления сообщения — клик по заголовку прыгает к оригиналу.
  const targetPinId = block?.event === 'chat_message_pinned' ? block.targetMessageId : undefined;
  const isPinnedEvent = Boolean(targetPinId);
  const jumpToPinned = () => {
    if (!targetPinId) return;
    useJumpStore.getState().request(message.conversationId, targetPinId, message.threadRootId);
  };

  const isTaskResultSet = block?.event === 'task_result_set';
  const resultSourceMessageId = isTaskResultSet ? block?.targetMessageId : undefined;
  const resultExcerpt = isTaskResultSet && block?.excerpt ? block.excerpt.trim() : '';
  const resultFiles = isTaskResultSet && block?.files ? block.files : [];
  const jumpToResultSource = () => {
    if (!resultSourceMessageId) return;
    useJumpStore
      .getState()
      .request(message.conversationId, resultSourceMessageId, message.threadRootId);
  };

  // Переход к сообщению-источнику (#1501): компактная строчная ссылка в том же
  // потоке `JournalBlockFrame` (эталон — `chat_message_pinned`), без тяжёлого
  // `ReplyHeader` и цветной заливки поверх обоев чата.
  const reply = message.reply;
  const replyAnchorId = message.replyToId ?? reply?.id ?? null;
  const canJumpToReply = !resultSourceMessageId && replyAnchorId !== null && !reply?.obliterated;
  const replyTitle = formatReplyTooltip(reply);
  const jumpToReply = () => {
    if (!replyAnchorId) return;
    useJumpStore.getState().request(message.conversationId, replyAnchorId, message.threadRootId);
  };

  return (
    <JournalBlockFrame
      message={message}
      icon={systemEventIcon(block)}
      systemActor={systemActor}
      showDate={showDate}
      header={
        <>
          {isPinnedEvent ? (
            <button
              type="button"
              onClick={jumpToPinned}
              className="inline cursor-pointer text-left text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
            >
              {label}
            </button>
          ) : isTaskResultSet ? (
            <>
              <span>
                {resultSourceMessageId
                  ? ui.chat.systemMessage.entity.taskResultFromMessage
                  : ui.chat.systemMessage.entity.taskResultSet}
              </span>
              {resultSourceMessageId ? (
                <span className="whitespace-nowrap">
                  <span aria-hidden>{'\u00A0· '}</span>
                  <button
                    type="button"
                    onClick={jumpToResultSource}
                    className="inline cursor-pointer text-left text-foreground/80 underline decoration-current/35 decoration-1 underline-offset-[3px] transition-colors hover:text-foreground hover:decoration-current focus-visible:outline-none focus-visible:underline"
                  >
                    <CornerUpLeft
                      className="mr-0.5 inline size-[0.65rem] align-[-0.1em]"
                      strokeWidth={1.75}
                      aria-hidden
                    />
                    {ui.chat.systemMessage.sourceMessageLink}
                  </button>
                </span>
              ) : null}
            </>
          ) : isTaskFilesAdded && block?.files ? (
            <span>
              {taskFilesPrefix}:{' '}
              {block.files.map((file, index) => (
                <span key={`${file.fileId}:${index}`}>
                  {index > 0 ? ', ' : null}
                  {file.url ? (
                    <button
                      type="button"
                      onClick={() =>
                        viewer.open({
                          fileId: file.fileId,
                          name: file.name,
                          mime: file.mime ?? 'application/octet-stream',
                          size: file.size ?? 0,
                          url: file.url!,
                          pdfUrl: file.pdfUrl ?? null,
                        })
                      }
                      className="inline cursor-pointer text-left text-foreground underline-offset-2 hover:underline"
                    >
                      {file.name}
                    </button>
                  ) : (
                    <span
                      title={ui.tasks.files.fileRemovedTooltip}
                      className="text-muted-foreground/70 line-through"
                    >
                      {file.name}
                    </span>
                  )}
                </span>
              ))}
            </span>
          ) : (
            <span className={cn(block?.event === 'task_overdue' && 'font-medium text-warning')}>
              {!block || block.event === 'legacy' ? <LinkifiedEntityText text={label} /> : label}
            </span>
          )}
          {canJumpToReply ? (
            <span className="whitespace-nowrap">
              <span aria-hidden>{'\u00A0· '}</span>
              <button
                type="button"
                onClick={jumpToReply}
                title={replyTitle}
                className="inline cursor-pointer text-left text-foreground/80 underline decoration-current/35 decoration-1 underline-offset-[3px] transition-colors hover:text-foreground hover:decoration-current focus-visible:outline-none focus-visible:underline"
              >
                <CornerUpLeft
                  className="mr-0.5 inline size-[0.65rem] align-[-0.1em]"
                  strokeWidth={1.75}
                  aria-hidden
                />
                {ui.chat.systemMessage.sourceMessageLink}
              </button>
            </span>
          ) : null}
        </>
      }
    >
      {note || resultExcerpt || resultFiles.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          <SystemResultPreview excerpt={resultExcerpt} files={resultFiles} />
          {note ? (
            <p className="text-sm leading-snug wrap-anywhere whitespace-pre-wrap">
              {note.label ? <span className="text-muted-foreground">{note.label}: </span> : null}
              <LinkifiedEntityText text={note.text} />
            </p>
          ) : null}
        </div>
      ) : null}
    </JournalBlockFrame>
  );
}
