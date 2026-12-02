import { Combine, SquareSplitHorizontal } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

/**
 * Кнопка раскладки вкладок на полосе вкладок карточки (#746, #1199): одна
 * область — «Разделить» (SquareSplitHorizontal — две половинки с зазором),
 * две — «Соединить» (Combine). Живёт в правом слоте последней полосы вкладок
 * рядом с кнопкой информации (`Info`, кружок «i»): формы иконок принципиально
 * разные и не конфликтуют, а правый угол шапки карточки полностью свободен
 * под глобальные утилиты портала.
 */
export function CardLayoutButton({
  groupCount,
  onSplit,
  onMerge,
  className,
}: {
  groupCount: number;
  onSplit: () => void;
  onMerge: () => void;
  className?: string;
}) {
  const split = groupCount < 2;
  const label = split ? ui.cardTabs.split : ui.cardTabs.merge;
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      onClick={split ? onSplit : onMerge}
      aria-label={label}
      title={label}
      className={cn('text-muted-foreground hover:text-foreground', className)}
    >
      {split ? (
        <SquareSplitHorizontal className="size-4" strokeWidth={1.75} />
      ) : (
        <Combine className="size-4" strokeWidth={1.75} />
      )}
    </Button>
  );
}
