import { Zap } from 'lucide-react';
import { ui, type UnreadBuckets } from '@nodus/contracts';
import {
  CountBadge,
  type CountBadgeSize,
  type CountBadgeTone,
} from '@nodus/ui/components/count-badge';
import { cn } from '@nodus/ui/lib/utils';

/**
 * Единые literal-px размеры чистой иконки срочной молнии (канон `CountBadge` #236:
 * без `rem`-классов вроде `size-4`, которые при `--ui-scale: 1.25` раздувались до 20px).
 */
const URGENT_ICON_SIZES: Record<CountBadgeSize, string> = {
  xs: 'size-[16px]',
  sm: 'size-[16px]',
  md: 'size-[18px]',
};

/** Фиксированные literal-px размеры тихой точки (`quiet`): золотая середина (не раздувается до 10px при `--ui-scale: 1.25`, #1511). */
const QUIET_DOT_SIZES: Record<CountBadgeSize, string> = {
  xs: 'size-[7px]',
  sm: 'size-[8px]',
  md: 'size-[8px]',
};

/** Проверяет, есть ли хоть одно непрочитанное сообщение в любом уровне важности. */
export function hasAnyUnread(unread: UnreadBuckets | null | undefined): boolean {
  if (!unread) return false;
  return unread.urgent > 0 || unread.important > 0 || unread.normal > 0 || unread.quiet > 0;
}

/**
 * Четырёхуровневый индикатор непрочитанных сообщений (#456, В1):
 * - чистая залитая молния фирменного цвета (`primary`, без квадратика и фона) — срочные (`urgent`);
 * - красный `CountBadge` — важные (`important`: личка, `@упоминания`, прямые ответы, треды);
 * - серый `CountBadge` (`muted`) — обычные рабочие (`normal`), когда срочных и важных 0;
 * - тихая точка — замьюченные или системные переходы (`quiet`), когда выше 0.
 */
export function PriorityCountBadge({
  unread,
  size = 'sm',
  importantTone = 'danger',
  showQuietDot = true,
  prefix,
  max,
  className,
}: {
  unread: UnreadBuckets | null | undefined;
  size?: CountBadgeSize;
  /** Тон важного счётчика (`danger` по умолчанию). */
  importantTone?: Extract<CountBadgeTone, 'danger' | 'dangerOutline'>;
  /** Показывать ли тихую точку для `quiet` (false в папках структуры и задачах, #2068). */
  showQuietDot?: boolean;
  /** Необязательный префикс перед числом (например, `+` в счётчике чата задачи). */
  prefix?: string;
  /** Потолок отображения числа (`null` — без обрезки, по умолчанию — стандарт `CountBadge`). */
  max?: number | null;
  className?: string;
}) {
  if (!unread) return null;
  if (unread.urgent > 0) {
    return (
      <span
        data-slot="urgent-unread-badge"
        role="status"
        aria-label={ui.chat.projectSpace.urgentUnreadHint}
        title={ui.chat.projectSpace.urgentUnreadHint}
        className={cn(
          'inline-flex shrink-0 items-center justify-center text-primary select-none',
          className,
        )}
      >
        <Zap className={URGENT_ICON_SIZES[size]} fill="currentColor" strokeWidth={0} aria-hidden />
      </span>
    );
  }
  if (unread.important > 0) {
    const count = max != null ? Math.min(unread.important, max) : unread.important;
    return (
      <CountBadge
        count={count}
        max={max !== undefined ? null : undefined}
        prefix={prefix}
        tone={importantTone}
        size={size}
        className={className}
      />
    );
  }
  if (unread.normal > 0) {
    const count = max != null ? Math.min(unread.normal, max) : unread.normal;
    return (
      <CountBadge
        count={count}
        max={max !== undefined ? null : undefined}
        prefix={prefix}
        tone="muted"
        size={size}
        className={className}
      />
    );
  }
  if (showQuietDot && unread.quiet > 0) {
    return (
      <span
        data-slot="quiet-unread-dot"
        role="status"
        aria-label={ui.chat.projectSpace.quietUnreadHint}
        title={ui.chat.projectSpace.quietUnreadHint}
        className={cn(
          'inline-block shrink-0 rounded-full bg-muted-foreground/55 dark:bg-foreground/45',
          QUIET_DOT_SIZES[size],
          className,
        )}
      />
    );
  }
  return null;
}
