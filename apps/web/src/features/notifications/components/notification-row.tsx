import { BellRing, MessageSquare, MessageSquareReply, Zap } from 'lucide-react';
import type { MouseEvent } from 'react';
import type { Notification, NotificationPriority } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { MentionSnippet } from '../../../shared/chat/mention-chip.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import { NotificationKindIcon } from './notification-kind-icon.js';
import { formatListTimestamp } from '../../../shared/lib/format.js';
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
 * Единая с мессенджером маркировка важности строки Центра уведомлений (#1511):
 * - `urgent` → фирменная молния `primary` + чип «Срочно»;
 * - `high` → красный маркер + чип «Важно» (`danger`);
 * - `medium` → спокойный нейтральный маркер «Обычное»;
 * - `low` → тихая приглушённая точка «Тихое».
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
  if (priority === 'high') {
    return (
      <span
        data-priority="high"
        title={label}
        aria-label={label}
        className={cn(
          'inline-flex h-4.5 shrink-0 items-center gap-1 rounded px-1.5 text-[11px] leading-none font-medium',
          muted ? 'bg-muted text-muted-foreground' : 'bg-danger/12 text-danger',
        )}
      >
        <span
          className={cn(
            'inline-block size-1.5 shrink-0 rounded-full',
            muted ? 'bg-muted-foreground/40' : 'bg-danger',
          )}
          aria-hidden
        />
        {label}
      </span>
    );
  }
  return (
    <span
      data-priority={priority}
      className={cn(
        'inline-flex size-1.5 shrink-0 rounded-full',
        muted
          ? 'bg-muted-foreground/30'
          : priority === 'medium'
            ? 'bg-muted-foreground/70'
            : 'bg-muted-foreground/35',
      )}
      title={label}
      aria-label={label}
    />
  );
}

function kindTitle(kind: Notification['kind']): string {
  return ui.notifications.kindTitles[kind];
}

/**
 * Строка Центра уведомлений (#100, #1199, #1511): кто (аватар) · что (выжимка) ·
 * где (источник) · когда + единая 4-уровневая метка важности (`Срочно`/`Важно`/
 * `Обычное`/`Тихое`). Прочитанные записи в «Истории» приглушены.
 */
export function NotificationRow({
  group,
  onOpen,
  read = false,
}: {
  group: NotificationGroup;
  onOpen: (item: Notification, sourceRect?: SourceRect) => void;
  read?: boolean;
}) {
  const item = group.latest;
  function handleClick(e: MouseEvent<HTMLElement>) {
    onOpen(item, rowSourceRect(e));
  }

  const where = item.conversationTitle ?? '';

  return (
    <article
      className={cn(
        'node-panel transition-colors hover:bg-accent/60',
        read && 'bg-card/60 opacity-75 hover:opacity-100',
      )}
    >
      <button type="button" onClick={handleClick} className="block w-full px-3.5 py-3 text-left">
        <div className="flex items-start gap-3">
          {item.actor === null && item.kind === 'rule_disabled' ? (
            <NotificationKindIcon kind={item.kind} className="size-9" />
          ) : (
            <PersonAvatar name={item.actor?.displayName ?? 'N'} className="size-9 shrink-0" />
          )}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <PriorityMark priority={item.priority} muted={read} />
              <span
                className={cn(
                  'truncate text-sm',
                  read ? 'font-medium text-foreground/80' : 'font-semibold text-foreground',
                )}
              >
                {item.actor?.displayName ?? kindTitle(item.kind)}
              </span>
              {group.count > 1 ? (
                <span className="font-mono text-xs text-muted-foreground tabular-nums">
                  +{formatCount(group.count - 1)}
                </span>
              ) : null}
              <span className="ml-auto shrink-0 font-mono text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                {formatListTimestamp(item.createdAt)}
              </span>
            </div>
            <div
              className={cn(
                'mt-0.5 truncate text-sm',
                read ? 'text-muted-foreground' : 'text-foreground/90',
              )}
            >
              {kindTitle(item.kind)}
              {item.preview ? ' · ' : ''}
              {item.preview ? <MentionSnippet text={item.preview} /> : null}
            </div>
            {where.length > 0 ? (
              <div className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
                {item.kind === 'chat.thread_reply' ? (
                  <MessageSquareReply className="size-3 shrink-0" strokeWidth={1.75} />
                ) : item.priority === 'urgent' ? (
                  <Zap
                    className="size-3 shrink-0 text-primary"
                    strokeWidth={0}
                    fill="currentColor"
                  />
                ) : item.priority === 'medium' ? (
                  <BellRing className="size-3 shrink-0" strokeWidth={1.75} />
                ) : (
                  <MessageSquare className="size-3 shrink-0" strokeWidth={1.75} />
                )}
                <span className="truncate">{where}</span>
              </div>
            ) : null}
          </div>
        </div>
      </button>
    </article>
  );
}
