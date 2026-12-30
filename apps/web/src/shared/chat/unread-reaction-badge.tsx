import { Heart } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

/**
 * Компактный маркер непросмотренных реакций на мои сообщения (#1845):
 * всегда одно сердечко без цифр и без эмодзи конкретной реакции.
 * - `list` — строка списка бесед (рядом со счётчиком `PriorityCountBadge`);
 * - `rail` — левый нижний угол аватарки в правой экспресс-полосе `RightRail`;
 * - `thread` — полоса обсуждения поста-корня `ThreadStrip`.
 */
export function UnreadReactionBadge({
  count,
  muted = false,
  variant = 'list',
  onFilled = false,
  className,
}: {
  count: number | null | undefined;
  /** Заглушённая беседа — спокойный приглушённый тон сердечка. */
  muted?: boolean;
  variant?: 'list' | 'rail' | 'thread';
  /** Залитая поверхность собственного поста (для контраста в `ThreadStrip`). */
  onFilled?: boolean;
  className?: string;
}) {
  if (!count || count <= 0) return null;

  if (variant === 'rail') {
    return (
      <span
        data-slot="unread-reaction-badge"
        role="status"
        aria-label={ui.chat.anchors.unreadReactionBadgeHint}
        title={ui.chat.anchors.unreadReactionBadgeHint}
        className={cn(
          'absolute -bottom-1 -left-1 inline-flex size-[15px] items-center justify-center rounded-full ring-[1.5px] ring-background select-none',
          muted ? 'bg-muted text-muted-foreground' : 'bg-danger text-danger-foreground',
          className,
        )}
      >
        <Heart className="size-[10px]" fill="currentColor" strokeWidth={0} aria-hidden />
      </span>
    );
  }

  if (variant === 'thread') {
    return (
      <span
        data-slot="thread-unread-reaction-badge"
        role="status"
        aria-label={ui.chat.anchors.unreadReactionBadgeHint}
        title={ui.chat.anchors.unreadReactionBadgeHint}
        className={cn(
          'inline-flex shrink-0 items-center justify-center text-danger select-none',
          onFilled && 'dark:text-danger',
          className,
        )}
      >
        <Heart className="size-[16px]" fill="currentColor" strokeWidth={0} aria-hidden />
      </span>
    );
  }

  return (
    <span
      data-slot="unread-reaction-badge"
      role="status"
      aria-label={ui.chat.anchors.unreadReactionBadgeHint}
      title={ui.chat.anchors.unreadReactionBadgeHint}
      className={cn(
        // Высота контейнера `h-[17px]` совпадает 1-в-1 с `CountBadge size="sm"`,
        // а `size-[17px]` Lucide Heart (глиф ~13px) с оптическим подъёмом `-translate-y-[0.5px]`
        // держит верх и низ сердца строго внутри вертикали счётчика, как в Telegram.
        'inline-flex h-[17px] w-[17px] shrink-0 items-center justify-center select-none',
        muted ? 'text-muted-foreground/65' : 'text-danger',
        className,
      )}
    >
      <Heart
        className="size-[17px] shrink-0 -translate-y-[0.5px]"
        fill="currentColor"
        strokeWidth={0}
        aria-hidden
      />
    </span>
  );
}
