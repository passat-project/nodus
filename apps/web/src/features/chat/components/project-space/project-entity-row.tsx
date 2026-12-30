import { BellOff, Building2, Calendar, Clock, Folder, Pin, User } from 'lucide-react';
import { ui, type ConversationListItem } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { useAuthStore } from '../../../../shared/auth-store.js';
import { ConversationAvatar } from '../../../../shared/chat/conversation-avatar.js';
import { isConversationEffectivelyMuted } from '../../../../shared/chat/conversations.js';
import { PriorityCountBadge, hasAnyUnread } from '../../../../shared/chat/priority-count-badge.js';
import { UnreadReactionBadge } from '../../../../shared/chat/unread-reaction-badge.js';
import {
  formatDayShort,
  formatListTimestamp,
  withoutPatronymic,
} from '../../../../shared/lib/format.js';
import { conversationTitle } from '../../lib/conversations.js';
import { ConversationMenu } from '../conversation-menu.js';
import { ConversationRowPreview } from '../conversation-row-preview.js';

/** Проверяет, истёк ли дедлайн открытой задачи/письма на текущий момент. */
function isOverdue(iso: string | null | undefined, closed: boolean): boolean {
  if (!iso || closed) return false;
  const ts = new Date(iso).getTime();
  return !Number.isNaN(ts) && ts < Date.now();
}

/**
 * Строка задачи или письма на вкладках «Задачи» и «Письма» пространства проекта (#1510):
 * - всегда ровно 2 компактные строки без вертикального раздувания;
 * - в узком режиме (`compact`, при открытой правой панели) не нагромождает метаданные —
 *   показывает номер, название, однострочное превью (или стадию/срок при пустом чате) и бейдж;
 * - в широком режиме (`!compact`) на том же горизонтальном полотне аккуратно показывает
 *   стадию, срок (с подсветкой просрочки), ответственного/контрагента и открытый проект.
 */
export function ProjectEntityRow({
  conversation,
  active,
  compact,
  showProjectName,
  onSelect,
}: {
  conversation: ConversationListItem;
  active: boolean;
  /** Суженный режим при открытой правой панели обсуждения. */
  compact: boolean;
  /** Показывать подпись открытого проекта (актуально для «Без проекта»). */
  showProjectName: boolean;
  onSelect: (conversation: ConversationListItem) => void;
}) {
  const meId = useAuthStore((s) => s.user?.id);
  const task = conversation.task;
  const letter = conversation.letter;
  const title = task?.title ?? letter?.subject ?? conversationTitle(conversation, meId);
  const last = conversation.lastMessage;

  const code = task ? `№ ${task.number}` : letter?.regNumber ? letter.regNumber : null;
  const stageName = task?.stageName ?? letter?.stageName ?? null;
  const deadline = task?.dueDate ?? letter?.responseDeadline ?? null;
  const overdue = isOverdue(deadline, Boolean(conversation.entityClosed));
  const assigneeName = task?.assignee ? withoutPatronymic(task.assignee.displayName) : null;
  const counterpartyName = letter?.counterpartyName ?? null;
  const projectLabel = showProjectName && conversation.project ? conversation.project.name : null;
  const hasPreview = Boolean(conversation.draft?.text || last);

  return (
    <ConversationMenu conversation={conversation}>
      <button
        type="button"
        data-row
        aria-current={active || undefined}
        onClick={() => onSelect(conversation)}
        className={cn(
          'mx-1 flex w-[calc(100%-0.5rem)] items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-accent/45',
          active && 'bg-accent/65 hover:bg-accent/65',
        )}
      >
        <ConversationAvatar
          conversation={conversation}
          meId={meId}
          className={cn('shrink-0', compact ? 'size-8' : 'size-9')}
          presenceRing={active ? 'accent' : 'card'}
        />

        <span className="min-w-0 flex-1">
          {/* Первая строка: номер, название, (на широком полотне — стадия и срок), статусные иконки и время. */}
          <span className="flex items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-1.5">
              {code && !title.startsWith(code) ? (
                <span className="shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
                  {code}
                </span>
              ) : null}
              <span className="min-w-0 truncate text-sm font-medium text-foreground" title={title}>
                {title}
              </span>
              {!compact && stageName ? (
                <span className="inline-flex h-4.5 shrink-0 items-center rounded bg-muted px-1.5 text-[11px] leading-none font-medium text-muted-foreground">
                  {stageName}
                </span>
              ) : null}
              {conversation.entityClosed ? (
                <span className="inline-flex h-4.5 shrink-0 items-center rounded bg-muted px-1.5 text-[11px] leading-none font-medium text-muted-foreground">
                  {conversation.type === 'letter'
                    ? ui.chat.projectSpace.closedLetterBadge
                    : ui.chat.projectSpace.closedTaskBadge}
                </span>
              ) : null}
              {conversation.pinned ? (
                <Pin
                  aria-label={ui.chat.convMenuPin}
                  className="size-3 shrink-0 text-muted-foreground"
                  strokeWidth={1.75}
                />
              ) : null}
              {isConversationEffectivelyMuted(conversation) ? (
                <BellOff
                  aria-label={ui.chat.convMenuMute}
                  className="size-3 shrink-0 text-muted-foreground"
                  strokeWidth={1.75}
                />
              ) : null}
              {conversation.snoozed ? (
                <Clock
                  aria-label={ui.chat.convMenuViewLater}
                  className="size-[0.8rem] shrink-0 text-warning"
                  strokeWidth={2}
                >
                  <title>{ui.chat.convMenuViewLater}</title>
                </Clock>
              ) : null}
            </span>

            <span className="flex shrink-0 items-center gap-2">
              {!compact && deadline ? (
                <span
                  className={cn(
                    'inline-flex items-center gap-1 font-mono text-label-sm text-muted-foreground tabular-nums',
                    overdue && 'font-medium text-danger',
                  )}
                >
                  <Calendar className="size-3 shrink-0" strokeWidth={1.75} />
                  {formatDayShort(deadline)}
                </span>
              ) : null}
              {last ? (
                <span className="whitespace-nowrap font-mono text-label-sm text-muted-foreground tabular-nums">
                  {formatListTimestamp(last.createdAt)}
                </span>
              ) : null}
            </span>
          </span>

          {/* Вторая строка: 1-строчное превью сообщения (или стадия+срок при пустом чате), опц. ответственный и бейдж. */}
          <span className="mt-0.5 flex items-center justify-between gap-2">
            <span className="flex min-w-0 flex-1 items-center gap-2 text-xs text-muted-foreground">
              {hasPreview ? (
                <ConversationRowPreview conversation={conversation} singleLine />
              ) : (
                <span className="flex min-w-0 items-center gap-2 truncate">
                  {stageName ? <span className="shrink-0">{stageName}</span> : null}
                  {deadline ? (
                    <span
                      className={cn(
                        'inline-flex shrink-0 items-center gap-1 font-mono text-label-sm tabular-nums',
                        overdue && 'font-medium text-danger',
                      )}
                    >
                      <Calendar className="size-3 shrink-0" strokeWidth={1.75} />
                      {formatDayShort(deadline)}
                    </span>
                  ) : null}
                </span>
              )}
              {!compact && assigneeName ? (
                <span className="hidden shrink-0 items-center gap-1 whitespace-nowrap sm:inline-flex">
                  <User className="size-3 shrink-0" strokeWidth={1.75} />
                  <span>{assigneeName}</span>
                </span>
              ) : null}
              {!compact && counterpartyName ? (
                <span className="hidden shrink-0 items-center gap-1 sm:inline-flex">
                  <Building2 className="size-3 shrink-0" strokeWidth={1.75} />
                  <span className="max-w-[200px] truncate">{counterpartyName}</span>
                </span>
              ) : null}
              {!compact && projectLabel ? (
                <span className="hidden shrink-0 items-center gap-1 text-muted-foreground/85 md:inline-flex">
                  <Folder className="size-3 shrink-0" strokeWidth={1.75} />
                  <span className="max-w-[200px] truncate">{projectLabel}</span>
                </span>
              ) : null}
            </span>
            {(conversation.unreadReactionsCount ?? 0) > 0 || hasAnyUnread(conversation.unread) ? (
              <span className="flex shrink-0 items-center gap-1.5">
                <UnreadReactionBadge
                  count={conversation.unreadReactionsCount}
                  muted={isConversationEffectivelyMuted(conversation)}
                />
                {hasAnyUnread(conversation.unread) ? (
                  <PriorityCountBadge unread={conversation.unread} size="sm" />
                ) : null}
              </span>
            ) : null}
          </span>
        </span>
      </button>
    </ConversationMenu>
  );
}
