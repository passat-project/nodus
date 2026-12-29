import {
  Check,
  ListChecks,
  Mail,
  Megaphone,
  MessageCircle,
  MessageSquareReply,
  Users,
  Zap,
} from 'lucide-react';
import type { MouseEvent } from 'react';
import type { Notification, NotificationPriority } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { MentionSnippet } from '../../../shared/chat/mention-chip.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import { UserDeactivatedBadge } from '../../../shared/ui/user-deactivated-badge.js';
import { NotificationKindGlyph, NotificationKindIcon } from './notification-kind-icon.js';
import { formatListTimestamp } from '../../../shared/lib/format.js';
import {
  presentFeedNotification,
  type ChatNotificationSourceKind,
} from '../model/format-notification.js';
import { formatCount, type NotificationGroup } from '../model/group-notifications.js';
import { rowSourceRect } from '../model/open-notification.js';
import type { SourceRect } from '../../../app/shell/slider-panel.js';

/** Человеческие подписи 4 уровней важности (единый словарь с мессенджером, #1511). */
const PRIORITY_LABEL: Record<NotificationPriority, string> = {
  urgent: ui.notifications.priorityUrgent,
  high: ui.notifications.priorityHigh,
  medium: ui.notifications.priorityMedium,
  low: ui.notifications.priorityLow,
};

/**
 * Маркировка важности строки Центра уведомлений (#1511, ревизия #1626):
 * - `urgent` → фирменная молния `primary` + чип «Срочно» (единственное выделение);
 * - `high`, `medium` и `low` → визуально не разделяются, спокойная нейтральная точка
 *   (сортировка в секции внимания по-прежнему держит `high` выше `medium`).
 */
function PriorityMark({ priority, muted }: { priority: NotificationPriority; muted?: boolean }) {
  const label = PRIORITY_LABEL[priority];
  if (priority === 'urgent') {
    return (
      <span
        data-priority="urgent"
        title={label}
        aria-label={label}
        className={cn(
          'inline-flex h-4.5 shrink-0 items-center gap-0.5 rounded px-1.5 text-[11px] leading-none font-medium',
          muted ? 'bg-muted text-muted-foreground' : 'bg-primary/12 text-primary',
        )}
      >
        <Zap className="size-3 shrink-0" fill="currentColor" strokeWidth={0} aria-hidden />
        {label}
      </span>
    );
  }
  return (
    <span
      data-priority={priority}
      className={cn(
        'inline-flex size-1.5 shrink-0 rounded-full',
        muted ? 'bg-muted-foreground/30' : 'bg-muted-foreground/55',
      )}
      title={label}
      aria-label={label}
    />
  );
}

/** Компактная иконка типа чат-источника в нижней строке карточки (личка / группа / канал / ветка / задача / письмо, #2021). */
function ChatSourceIcon({ kind }: { kind: ChatNotificationSourceKind }) {
  const cls = 'size-3 shrink-0';
  switch (kind) {
    case 'direct':
      return <MessageCircle className={cls} strokeWidth={1.75} aria-hidden />;
    case 'group':
      return <Users className={cls} strokeWidth={1.75} aria-hidden />;
    case 'channel':
      return <Megaphone className={cls} strokeWidth={1.75} aria-hidden />;
    case 'thread':
      return <MessageSquareReply className={cls} strokeWidth={1.75} aria-hidden />;
    case 'task':
      return <ListChecks className={cls} strokeWidth={1.75} aria-hidden />;
    case 'letter':
      return <Mail className={cls} strokeWidth={1.75} aria-hidden />;
  }
}

/**
 * Строка Центра уведомлений (#100, #1199, #1511, #1626, #2021):
 * - для чатов: аватар автора · сообщение · явная подпись источника (личное / группа / канал / чат задачи);
 * - для сущностей (задачи, письма, встречи, проекты, система): иконка события или аватар,
 *   сверху название объекта (без кода ПП-), снизу подробная причина.
 * В ленте «Новые» все строки (включая `urgent`) держат единый правый слот под hover-галочку,
 * чтобы столбец времени стоял строго по одной вертикали (`Δx = 0px`).
 */
export function NotificationRow({
  group,
  onOpen,
  onMarkRead,
  read = false,
}: {
  group: NotificationGroup;
  onOpen: (item: Notification, sourceRect?: SourceRect) => void;
  /** Быстрая галочка «Прочитано» (#2021): гасит только записи колокольчика (не чат в Мессенджере). */
  onMarkRead?: (group: NotificationGroup) => void;
  read?: boolean;
}) {
  const item = group.latest;
  const view = presentFeedNotification(item);
  const isRead = read || item.readAt !== null;
  const reserveActionSlot = !read && onMarkRead !== undefined;
  const canMarkRead = !isRead && item.priority !== 'urgent' && onMarkRead !== undefined;
  function handleClick(e: MouseEvent<HTMLElement>) {
    onOpen(item, rowSourceRect(e));
  }

  return (
    <article
      className={cn(
        'group/row relative node-panel transition-colors hover:bg-accent/60',
        read && 'bg-card/60 opacity-75 hover:opacity-100',
      )}
    >
      <button
        type="button"
        onClick={handleClick}
        className={cn('block w-full px-3.5 py-3 text-left', reserveActionSlot && 'pr-12')}
      >
        <div className="flex items-start gap-3">
          {item.actor === null ? (
            <NotificationKindIcon kind={item.kind} className="size-9" />
          ) : (
            <PersonAvatar
              name={item.actor.displayName}
              avatarUrl={item.actor.avatarUrl}
              className="size-9 shrink-0"
            />
          )}
          <div className="min-w-0 flex-1">
            <div className="flex items-start gap-2">
              <span className="flex h-[22px] shrink-0 items-center">
                <PriorityMark priority={item.priority} muted={read} />
              </span>
              <span
                className={cn(
                  'min-w-0 flex-1 text-sm leading-snug [overflow-wrap:anywhere]',
                  view.layout === 'entity' ? 'line-clamp-2' : 'truncate',
                  read ? 'font-medium text-foreground/80' : 'font-semibold text-foreground',
                )}
              >
                {view.title}
              </span>
              <span className="ml-auto flex h-[22px] shrink-0 items-center gap-2">
                {item.actor ? <UserDeactivatedBadge user={item.actor} /> : null}
                {group.count > 1 ? (
                  <span className="font-mono text-xs text-muted-foreground tabular-nums">
                    +{formatCount(group.count - 1)}
                  </span>
                ) : null}
                <span className="font-mono text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                  {formatListTimestamp(item.createdAt)}
                </span>
              </span>
            </div>
            <div
              className={cn(
                'mt-1 flex items-start gap-1.5 text-xs leading-relaxed',
                read ? 'text-muted-foreground/80' : 'text-muted-foreground',
              )}
            >
              {view.layout === 'entity' && item.actor !== null ? (
                <NotificationKindGlyph kind={item.kind} className="mt-[2px]" />
              ) : null}
              <span className="line-clamp-2 min-w-0 flex-1 [overflow-wrap:anywhere]">
                <MentionSnippet text={view.reason} />
              </span>
            </div>
            {view.chatSource ? (
              <div
                data-chat-source={view.chatSource.kind}
                className="mt-1 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
              >
                <ChatSourceIcon kind={view.chatSource.kind} />
                <span className="min-w-0 truncate">
                  {view.context
                    ? `${view.chatSource.label} · ${view.context}`
                    : view.chatSource.label}
                </span>
              </div>
            ) : null}
          </div>
        </div>
      </button>
      {canMarkRead ? (
        <button
          type="button"
          onClick={() => onMarkRead(group)}
          title={ui.notifications.markReadAction}
          aria-label={ui.notifications.markReadAction}
          className="absolute top-1/2 right-2 flex size-[1.8rem] -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-background/80 hover:text-foreground focus-visible:opacity-100 group-hover/row:opacity-100 max-md:opacity-100"
        >
          <Check className="size-[0.8rem]" strokeWidth={2} />
        </button>
      ) : null}
    </article>
  );
}
