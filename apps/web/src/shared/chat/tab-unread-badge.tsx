import type { UnreadBuckets } from '@nodus/contracts';
import { CountBadge } from '@nodus/ui/components/count-badge';
import { cn } from '@nodus/ui/lib/utils';

import { PriorityCountBadge, hasAnyUnread } from './priority-count-badge.js';

/**
 * Счётчик непрочитанного на вкладке топбара и мессенджера (#409, #456):
 * для вкладок мессенджера рендерит `PriorityCountBadge` (красный = только важные,
 * серый = обычные, точка = тихие); для прочих вкладок (например, «Новые» писем)
 * сохраняет числовой `CountBadge` (`dangerOutline`). Ноль не рендерится.
 */
export function TabUnreadBadge({
  count,
  unread,
  className,
}: {
  count?: number;
  unread?: UnreadBuckets;
  className?: string;
}) {
  if (unread) {
    if (!hasAnyUnread(unread)) return null;
    return (
      <PriorityCountBadge
        unread={unread}
        size="sm"
        importantTone="dangerOutline"
        className={cn('ml-1.5 shrink-0', className)}
      />
    );
  }
  if (!count || count <= 0) return null;
  return (
    <CountBadge
      count={count}
      tone="dangerOutline"
      size="sm"
      className={cn('ml-1.5 shrink-0', className)}
    />
  );
}
