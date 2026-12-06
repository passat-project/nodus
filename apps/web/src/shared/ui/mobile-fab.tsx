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
        'absolute right-4 bottom-4 z-20 flex size-14 items-center justify-center rounded-2xl',
        'bg-primary/70 text-primary-foreground shadow-md ring-1 ring-primary-foreground/20 backdrop-blur-md',
        'transition-transform active:scale-95 active:bg-primary/90 hover:bg-primary/85',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        className,
      )}
    >
      {icon ?? <Plus className="size-6" strokeWidth={2.25} aria-hidden />}
    </button>
  );
}
