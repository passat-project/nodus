import { ArrowDown, ArrowUp } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

/** Стрелки порядка строки панели (кнопки из статуса, действия, ветки старта):
 *  по умолчанию проявляются на ховере строки; при `alwaysVisible` видны всегда
 *  (для списков, где порядок влияет на логику, например приоритет веток старта). */
export function ReorderButtons({
  index,
  count,
  onMove,
  alwaysVisible = false,
}: {
  index: number;
  count: number;
  onMove: (to: number) => void;
  /** Оставлять стрелки видимыми приглушённо даже без наведения курсора. */
  alwaysVisible?: boolean;
}) {
  return (
    <span
      className={cn(
        'flex shrink-0 flex-col transition-opacity group-hover:opacity-100 focus-within:opacity-100',
        alwaysVisible ? 'opacity-65 hover:opacity-100' : 'opacity-0',
      )}
    >
      <button
        type="button"
        aria-label={ui.automation.moveUp}
        disabled={index === 0}
        onClick={() => onMove(index - 1)}
        className="rounded p-0.5 hover:bg-accent disabled:opacity-30"
      >
        <ArrowUp className="size-3" strokeWidth={1.75} />
      </button>
      <button
        type="button"
        aria-label={ui.automation.moveDown}
        disabled={index === count - 1}
        onClick={() => onMove(index + 1)}
        className="rounded p-0.5 hover:bg-accent disabled:opacity-30"
      >
        <ArrowDown className="size-3" strokeWidth={1.75} />
      </button>
    </span>
  );
}
