import { Bell } from 'lucide-react';
import { ui, type UnreadBuckets } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import { PriorityCountBadge, hasAnyUnread } from '../../../shared/chat/priority-count-badge.js';
import { useNotificationSummary } from '../api/notifications-api.js';
import { useNotificationDetailStore } from '../model/detail-store.js';

/**
 * Кнопка-колокольчик глобальных утилит (#1199, #1511): единая точка входа в Центр
 * уведомлений и в топбаре, и в шапке любой открытой карточки сущности.
 * Единая с мессенджером 4-уровневая шкала (`PriorityCountBadge`):
 * - `urgent` → фирменная молния;
 * - `high` → красный счётчик количества важных;
 * - `medium` → серый счётчик количества обычных (когда важных 0);
 * - `low` → тихая точка (когда выше 0).
 */
export function NotificationsBellButton({
  className,
  iconClassName = 'size-4',
}: { className?: string; iconClassName?: string } = {}) {
  const summary = useNotificationSummary();
  const centerOpen = useNotificationDetailStore((s) => s.centerOpen);
  const toggleCenter = useNotificationDetailStore((s) => s.toggleCenter);
  const unread: UnreadBuckets | null = summary.data
    ? {
        urgent: summary.data.urgent,
        important: summary.data.high,
        normal: summary.data.medium,
        quiet: summary.data.low,
      }
    : null;
  const hasUnread = hasAnyUnread(unread);
  const isDotOnly =
    unread !== null &&
    unread.urgent === 0 &&
    unread.important === 0 &&
    unread.normal === 0 &&
    unread.quiet > 0;

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      onClick={toggleCenter}
      aria-label={ui.notifications.bellLabel}
      title={ui.notifications.bellLabel}
      aria-pressed={centerOpen}
      className={cn(
        'relative text-muted-foreground hover:bg-accent hover:text-foreground',
        className,
      )}
    >
      <Bell className={iconClassName} strokeWidth={1.75} />
      {hasUnread && unread ? (
        <PriorityCountBadge
          unread={unread}
          size="xs"
          className={cn(
            'absolute',
            unread.urgent > 0
              ? 'top-0 right-0'
              : isDotOnly
                ? 'top-0.5 right-0.5'
                : '-top-0.5 -right-0.5',
          )}
        />
      ) : null}
    </Button>
  );
}
