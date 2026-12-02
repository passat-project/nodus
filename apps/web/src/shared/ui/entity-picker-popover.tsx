import type { ReactNode } from 'react';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

/**
 * Единая оболочка выпадающих пикеров сущностей (#1195, правило №11
 * `nodus-ui-style`): форма — список строго по ширине поля-триггера,
 * инлайн-чип в карточке — единый стандарт 22rem. Внутри — закреплённый
 * поиск сверху, прокручиваемый список и опциональный футер действия.
 */

/** Ширина списка: поле формы (по триггеру) или компактный инлайн-триггер. */
export type EntityPickerWidth = 'field' | 'inline';

/** Класс строки списка: один калибр во всех пикерах (42px, радиус 8). */
export function entityPickerRowClass(selected = false): string {
  return cn(
    'flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm transition-colors',
    selected
      ? 'bg-accent/40 text-port'
      : 'text-secondary-foreground hover:bg-accent/60 focus-visible:bg-accent/60',
  );
}

export function EntityPickerPopover({
  open,
  onOpenChange,
  trigger,
  width = 'field',
  ariaLabel,
  search,
  footer,
  children,
  className,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Кнопка/чип-триггер: поповер привязывается к его ширине (`field`). */
  trigger: ReactNode;
  width?: EntityPickerWidth;
  /** Доступное имя триггера (пикеры передают aria-label поля). */
  ariaLabel?: string;
  /** Закреплённая строка поиска сверху (не участвует в прокрутке списка). */
  search?: ReactNode;
  /** Футер действия снизу (например, «Создать проект»). */
  footer?: ReactNode;
  /** Строки списка (обычно на `entityPickerRowClass`). */
  children: ReactNode;
  className?: string;
}) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild aria-label={ariaLabel}>
        {trigger}
      </PopoverTrigger>
      <PopoverContent
        align="start"
        collisionPadding={8}
        className={cn(
          // Клип по вьюпорту — независимо от ширины триггера и зума.
          'max-w-[calc(100vw-1rem)] p-0',
          width === 'inline' ? 'w-[22rem]' : 'w-(--radix-popover-trigger-width) min-w-0',
          className,
        )}
      >
        {search ? <div className="border-b border-border p-2">{search}</div> : null}
        <div
          className="max-h-[min(18rem,var(--radix-popover-content-available-height))] overflow-y-auto p-1.5"
          data-no-scrollbar
        >
          {children}
        </div>
        {footer ? <div className="border-t border-border p-2">{footer}</div> : null}
      </PopoverContent>
    </Popover>
  );
}
