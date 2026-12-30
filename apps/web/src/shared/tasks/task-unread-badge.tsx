import { MessageSquare } from 'lucide-react';
import { ui, type UnreadBuckets } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { PriorityCountBadge } from '../chat/priority-count-badge.js';

/** Потолок отображаемого числа непрочитанных: до 999 точным числом без «+99+» (#2028). */
const MAX_DISPLAY_UNREAD = 999;

/**
 * Счётчик непрочитанных сообщений чата задачи (#2028, #2068):
 * - серое нейтральное облачко `MessageSquare` + единый `PriorityCountBadge` по приоритету
 *   без тихой точки (`urgent` → молния, `important` → красный `+N`, `normal` → серый `+N`);
 * - при 0 видимых непрочитанных не рендерится вовсе, чтобы прочитанные задачи не создавали шума;
 * - источник истины — `task.unreadCommentsBuckets` / `task.unreadCommentsCount` в кэше
 *   TanStack Query (точечно патчится по WS и `POST /read` через `patchTaskUnreadInCache`);
 * - `variant="row"` (списки/таблицы): фиксированный слот `min-w-[54px] justify-start`
 *   у правого края ячейки «Название» держит все облачка на одной вертикальной оси (`Δx = 0px`).
 */
export function TaskUnreadBadge({
  task,
  variant = 'card',
  className,
}: {
  task: { id: string; unreadCommentsCount?: number; unreadCommentsBuckets?: UnreadBuckets };
  variant?: 'card' | 'row';
  className?: string;
}) {
  const count = task.unreadCommentsCount ?? 0;
  const buckets: UnreadBuckets | null = task.unreadCommentsBuckets
    ? task.unreadCommentsBuckets
    : count > 0
      ? { urgent: 0, important: 0, normal: count, quiet: 0 }
      : null;
  const visibleTotal = buckets ? buckets.urgent + buckets.important + buckets.normal : 0;
  if (!buckets || visibleTotal <= 0) return null;
  const hint = ui.tasks.unreadCommentsHint(visibleTotal);

  return (
    <span
      data-task-unread-badge=""
      title={hint}
      aria-label={hint}
      className={cn(
        'inline-flex h-[20px] shrink-0 items-center gap-1 rounded select-none',
        variant === 'row' && 'min-w-[54px] justify-start',
        className,
      )}
    >
      <MessageSquare
        className="size-3 shrink-0 text-muted-foreground"
        strokeWidth={2}
        aria-hidden
      />
      <PriorityCountBadge
        unread={buckets}
        size="sm"
        prefix="+"
        max={MAX_DISPLAY_UNREAD}
        showQuietDot={false}
      />
    </span>
  );
}
