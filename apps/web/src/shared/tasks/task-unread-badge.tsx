import { MessageSquare } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { CountBadge } from '@nodus/ui/components/count-badge';
import { cn } from '@nodus/ui/lib/utils';

/** Потолок отображаемого числа непрочитанных: до 999 точным числом без «+99+» (#2028). */
const MAX_DISPLAY_UNREAD = 999;

/**
 * Счётчик непрочитанных сообщений чата задачи (#2028):
 * - серое нейтральное облачко `MessageSquare` (в тон иконок карточки) + родной красный
 *   `CountBadge` с префиксом `+` (`+3`, `+12`, `+124`);
 * - при `0` непрочитанных не рендерится вовсе, чтобы прочитанные задачи не создавали шума;
 * - источник истины — `task.unreadCommentsCount` в кэше TanStack Query (точечно патчится
 *   по WS и `POST /read` через `patchTaskUnreadInCache`, без лишних Zustand-подписок);
 * - `variant="row"` (списки/таблицы): фиксированный слот `min-w-[54px] justify-start`
 *   у правого края ячейки «Название» держит все облачка на одной вертикальной оси (`Δx = 0px`).
 */
export function TaskUnreadBadge({
  task,
  variant = 'card',
  className,
}: {
  task: { id: string; unreadCommentsCount?: number };
  variant?: 'card' | 'row';
  className?: string;
}) {
  const count = task.unreadCommentsCount ?? 0;
  if (count <= 0) return null;
  const clamped = Math.min(count, MAX_DISPLAY_UNREAD);
  const hint = ui.tasks.unreadCommentsHint(count);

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
      <CountBadge count={clamped} max={null} prefix="+" tone="danger" size="sm" />
    </span>
  );
}
