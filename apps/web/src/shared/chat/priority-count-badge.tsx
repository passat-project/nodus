import { Zap } from 'lucide-react';
import { ui, type UnreadBuckets } from '@nodus/contracts';
import {
  CountBadge,
  type CountBadgeSize,
  type CountBadgeTone,
} from '@nodus/ui/components/count-badge';
import { cn } from '@nodus/ui/lib/utils';

/** Чётные размеры чистой иконки срочной молнии (без рамки и фона, фирменный цвет `primary`). */
const URGENT_ICON_SIZES: Record<CountBadgeSize, string> = {
  xs: 'size-[14px]',
  sm: 'size-4',
  md: 'size-[18px]',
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
  className,
}: {
  unread: UnreadBuckets | null | undefined;
  size?: CountBadgeSize;
  /** Тон важного счётчика (`danger` по умолчанию). */
  importantTone?: Extract<CountBadgeTone, 'danger' | 'dangerOutline'>;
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
    return (
      <CountBadge count={unread.important} tone={importantTone} size={size} className={className} />
    );
  }
  if (unread.normal > 0) {
    return <CountBadge count={unread.normal} tone="muted" size={size} className={className} />;
  }
  if (unread.quiet > 0) {
    return (
      <span
        data-slot="quiet-unread-dot"
        role="status"
        aria-label={ui.chat.projectSpace.quietUnreadHint}
        title={ui.chat.projectSpace.quietUnreadHint}
        className={cn(
          'inline-block size-2 shrink-0 rounded-full bg-muted-foreground/45',
          className,
        )}
      />
    );
  }
  return null;
}
