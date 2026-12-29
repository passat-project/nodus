import { Search } from 'lucide-react';
import { useEffect, useState, type RefObject } from 'react';
import { CountBadge } from '@nodus/ui/components/count-badge';
import { cn } from '@nodus/ui/lib/utils';

/** Пороги плавного сворачивания строки поиска в значок лупы по ширине свободного слота (`flex-1`), с гистерезисом. */
export const COMPACT_SEARCH_ENTER_PX = 140;
export const COMPACT_SEARCH_EXIT_PX = 160;

/**
 * Отслеживает ширину свободного слота поиска между `left` и `right` и включает
 * компактный значок лупы только в самом конце, когда поле уже сжалось до `< 140px`.
 */
export function useCompactSearchSlot(
  slotRef: RefObject<HTMLDivElement | null>,
  disabled: boolean,
): boolean {
  const [tooNarrow, setTooNarrow] = useState(false);

  useEffect(() => {
    if (disabled) {
      setTooNarrow(false);
      return;
    }
    const el = slotRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    /** Обновляет состояние с гистерезисом (`140px` вход / `160px` выход), исключая дрожание на границе. */
    const measure = (width: number) => {
      if (width <= 0) return;
      setTooNarrow((prev) =>
        prev ? width < COMPACT_SEARCH_EXIT_PX : width < COMPACT_SEARCH_ENTER_PX,
      );
    };
    measure(el.getBoundingClientRect().width);
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) measure(entry.contentRect.width);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [slotRef, disabled]);

  return tooNarrow;
}

/** Компактная безбордерная кнопка-значок поиска для тесной шапки (удерживает шапку в `h-14`). */
export function CompactSearchTrigger({
  open,
  activeCount,
  label,
  onToggle,
}: {
  open: boolean;
  activeCount: number;
  label: string;
  onToggle: () => void;
}) {
  const hasActive = activeCount > 0;
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={label}
      aria-expanded={open}
      title={label}
      className={cn(
        'inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-lg px-2 text-sm transition-colors outline-none',
        'focus-visible:ring-1 focus-visible:ring-ring/40',
        open || hasActive
          ? 'bg-primary/10 text-primary hover:bg-primary/15'
          : 'bg-transparent text-muted-foreground hover:bg-accent/60 hover:text-foreground',
      )}
    >
      <Search className="size-[0.8rem] shrink-0" strokeWidth={1.75} />
      {hasActive ? <CountBadge count={activeCount} tone="primary" size="xs" /> : null}
    </button>
  );
}
