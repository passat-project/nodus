import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

/**
 * Кнопка-тоггл 1-клик фильтра «Только непрочитанные» внутри правого края строки поиска (#1510):
 * понятный с первого взгляда компактный чип «Новые» с индикаторной точкой вместо абстрактной иконки.
 */
export function UnreadFilterToggle({
  active,
  onToggle,
  className,
}: {
  active: boolean;
  onToggle: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      aria-label={ui.chat.projectSpace.unreadOnlyToggle}
      title={ui.chat.projectSpace.unreadOnlyToggle}
      onClick={onToggle}
      className={cn(
        'inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md px-2 text-[11px] leading-none font-medium transition-colors',
        active
          ? 'bg-primary/15 text-primary hover:bg-primary/20'
          : 'text-muted-foreground hover:bg-accent hover:text-foreground',
        className,
      )}
    >
      <span
        aria-hidden
        className={cn(
          'size-1.5 shrink-0 rounded-full transition-colors',
          active ? 'bg-primary' : 'bg-muted-foreground/60',
        )}
      />
      <span>{ui.chat.projectSpace.unreadOnlyShort}</span>
    </button>
  );
}
