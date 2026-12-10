import { Zap } from 'lucide-react';
import { ui, type UnreadBuckets } from '@nodus/contracts';
import {
  CountBadge,
  type CountBadgeSize,
  type CountBadgeTone,
} from '@nodus/ui/components/count-badge';
import { cn } from '@nodus/ui/lib/utils';

/** Габариты значка срочной молнии 1-в-1 с калибром `CountBadge` (`xs`/`sm`/`md`). */
const URGENT_SIZES: Record<CountBadgeSize, { box: string; icon: string }> = {
  xs: { box: 'h-[15px] w-[15px]', icon: 'size-[10px]' },
  sm: { box: 'h-[17px] w-[17px]', icon: 'size-[12px]' },
  md: { box: 'h-[20px] w-[20px]', icon: 'size-[12px]' },
};

/** Проверяет, есть ли хоть одно непрочитанное сообщение в любом уровне важности. */
export function hasAnyUnread(unread: UnreadBuckets | null | undefined): boolean {
  if (!unread) return false;
  return unread.urgent > 0 || unread.important > 0 || unread.normal > 0 || unread.quiet > 0;
}

/**
 * Четырёхуровневый индикатор непрочитанных сообщений (#456, В1):
 * - золотисто-янтарный бейдж со значком молнии (`warning`, без цифр) — срочные (`urgent`);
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
    const dims = URGENT_SIZES[size];
    return (
      <span
        data-slot="urgent-unread-badge"
        role="status"
        aria-label={ui.chat.projectSpace.urgentUnreadHint}
        title={ui.chat.projectSpace.urgentUnreadHint}
        className={cn(
          'inline-flex shrink-0 items-center justify-center rounded bg-warning text-warning-foreground select-none',
          dims.box,
          className,
        )}
      >
        <Zap
          className={cn(dims.icon, 'translate-y-[0.5px]')}
          fill="currentColor"
          strokeWidth={0}
          aria-hidden
        />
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
