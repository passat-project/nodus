import type { ReactNode } from 'react';
import { Plus } from 'lucide-react';
import { cn } from '@nodus/ui/lib/utils';

export interface MobileFabProps {
  /** Подпись для доступности (`aria-label` и `title`). */
  label: string;
  /** Обработчик нажатия. */
  onClick: () => void;
  /** Кастомная иконка (по умолчанию крупный «+»). */
  icon?: ReactNode;
  /** Дополнительные классы позиционирования. */
  className?: string;
}

/**
 * Полупрозрачная плавающая кнопка создания (FAB) для мобильного интерфейса (`< 768px`, #1283):
 * - закреплена справа внизу в зоне большого правого пальца (как в Telegram / Битрикс24);
 * - позиционируется внутри `relative`-контейнера экрана, поэтому не перекрывает открытые
 *   карточки стека и автоматически прячется при открытой клавиатуре (`data-mobile-fab`).
 */
export function MobileFab({ label, onClick, icon, className }: MobileFabProps) {
  return (
    <button
      type="button"
      data-mobile-fab=""
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn(
        'absolute right-4 bottom-3 z-20 grid size-12 place-items-center rounded-[15px]',
        'border border-primary/30 bg-primary/80 text-primary-foreground backdrop-blur-md',
        'transition-colors active:bg-primary',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        className,
      )}
    >
      {icon ?? <Plus className="size-[22px]" strokeWidth={1.8} aria-hidden />}
    </button>
  );
}
