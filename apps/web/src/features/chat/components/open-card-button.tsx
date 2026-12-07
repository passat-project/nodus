import { SquareArrowOutUpRight } from 'lucide-react';
import { cn } from '@nodus/ui/lib/utils';

/**
 * Кнопка сущности беседы в баре (#753/#754): «Открыть задачу/проект/письмо» —
 * один вид на все типы, открывает карточку сущности поверх мессенджера (стек ADR-0009).
 * На мобильном (`compact`) отображается компактной иконкой-кнопкой, чтобы не сжимать заголовок.
 */
export function OpenCardButton({
  label,
  compact = false,
  onClick,
}: {
  label: string;
  compact?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className={cn(
        'inline-flex items-center rounded-md border border-border text-xs font-medium text-muted-foreground transition-colors hover:border-input hover:text-foreground',
        compact ? 'size-9 justify-center' : 'gap-1.5 px-2.5 py-1.5',
      )}
    >
      {compact ? null : label}
      <SquareArrowOutUpRight className="size-3.5" strokeWidth={1.75} />
    </button>
  );
}
