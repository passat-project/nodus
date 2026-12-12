import type { ReactNode } from 'react';
import {
  AlertTriangle,
  Archive,
  BadgeCheck,
  CornerDownRight,
  Image,
  Info,
  Mail,
  Pencil,
  Pin,
  Shield,
  SlidersHorizontal,
  UserCheck,
  UserMinus,
  UserPlus,
  Users,
  Zap,
} from 'lucide-react';
import {
  formatSystemBlockText,
  isSystemActorMessage,
  ui,
  type ChatMessage,
  type SystemBlock,
} from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { JournalBlockFrame } from './journal-block-frame.js';
import { useJumpStore } from './jump-store.js';
import { LinkifiedText } from './message-text.js';

/** Иконка системной строки по типу события (чётный размер `0.7rem` = 14px при 1rem=20px). */
function systemEventIcon(block: SystemBlock | null): ReactNode {
  const baseClass = 'size-[0.7rem] shrink-0';
  if (!block || block.event === 'legacy') {
    return <Info className={baseClass} strokeWidth={1.75} aria-hidden />;
  }
  switch (block.event) {
    case 'task_overdue':
      return (
        <AlertTriangle className={cn(baseClass, 'text-warning')} strokeWidth={1.75} aria-hidden />
      );
    case 'chat_members_added':
      return <UserPlus className={baseClass} strokeWidth={1.75} aria-hidden />;
    case 'chat_member_removed':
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
  const block = message.block?.kind === 'system' ? message.block : null;
  const systemActor = isSystemActorMessage(message.kind, block, message.author.id);
  const label = formatSystemBlockText(block, message.text);
  const note = systemBlockNote(block);

  // Для события закрепления сообщения — клик по заголовку прыгает к оригиналу.
  const targetPinId = block?.event === 'chat_message_pinned' ? block.targetMessageId : undefined;
  const isPinnedEvent = Boolean(targetPinId);
  const jumpToPinned = () => {
    if (!targetPinId) return;
    useJumpStore.getState().request(message.conversationId, targetPinId, message.threadRootId);
  };

  return (
    <JournalBlockFrame
      message={message}
      icon={systemEventIcon(block)}
      systemActor={systemActor}
      showDate={showDate}
      header={
        isPinnedEvent ? (
          <button
            type="button"
            onClick={jumpToPinned}
            className="inline cursor-pointer text-left text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          >
            {label}
          </button>
        ) : (
          <span className={cn(block?.event === 'task_overdue' && 'font-medium text-warning')}>
            {!block || block.event === 'legacy' ? <LinkifiedText text={label} /> : label}
          </span>
        )
      }
    >
      {note ? (
        <p className="text-sm leading-snug wrap-anywhere whitespace-pre-wrap">
          {note.label ? <span className="text-muted-foreground">{note.label}: </span> : null}
          <LinkifiedText text={note.text} />
        </p>
      ) : null}
    </JournalBlockFrame>
  );
}
