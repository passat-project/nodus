import { ui, type UnreadBuckets } from '@nodus/contracts';
import {
  CountBadge,
  type CountBadgeSize,
  type CountBadgeTone,
} from '@nodus/ui/components/count-badge';
import { cn } from '@nodus/ui/lib/utils';

/** Проверяет, есть ли хоть одно непрочитанное сообщение в любом уровне важности. */
export function hasAnyUnread(unread: UnreadBuckets | null | undefined): boolean {
  if (!unread) return false;
  return unread.important > 0 || unread.normal > 0 || unread.quiet > 0;
}

/**
 * Трёхуровневый счётчик непрочитанных сообщений (#456, В1):
 * - красный `CountBadge` — строго число важных (`important`: срочные, личка,
 *   `@упоминания`, прямые ответы, наблюдаемые треды);
 * - серый `CountBadge` (`muted`) — обычные рабочие (`normal`), только когда важных 0;
 * - тихая точка — системные блоки или замьюченные (`quiet`), когда важных и обычных 0.
 */
export function PriorityCountBadge({
  unread,
  size = 'sm',
  importantTone = 'danger',
  className,
}: {
  unread: UnreadBuckets | null | undefined;
  size?: CountBadgeSize;
  /** Тон важного счётчика: `danger` в списках/рейке, `dangerOutline` в топбаре. */
  importantTone?: Extract<CountBadgeTone, 'danger' | 'dangerOutline'>;
  className?: string;
}) {
  if (!unread) return null;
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
