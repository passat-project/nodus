import { Search } from 'lucide-react';
import { useRef, type ComponentProps, type KeyboardEvent, type ReactNode } from 'react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { Spinner } from '@nodus/ui/components/spinner';
import { cn } from '@nodus/ui/lib/utils';

/**
 * Единая оболочка выпадающих пикеров сущностей (#1195, правило №11
 * `nodus-ui-style`): форма — список строго по ширине поля-триггера,
 * инлайн-чип в карточке — единый стандарт 22rem. Внутри — закреплённый
 * поиск, непрыгающая фиксированная высота списка, клавиатурная навигация
 * (↑/↓/Home/End/Enter/Esc) и опциональный футер действия.
 */

/** Ширина списка: поле формы (по триггеру) или компактный инлайн-триггер. */
export type EntityPickerWidth = 'field' | 'inline';

/** Класс строки списка: один калибр во всех пикерах (радиус 8, 8×8). */
export function entityPickerRowClass(selected = false): string {
  return cn(
    'flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm transition-colors outline-none data-[active=true]:bg-accent/60',
    selected
      ? 'bg-accent/40 text-port'
      : 'text-secondary-foreground hover:bg-accent/60 focus:bg-accent/60',
  );
}

/** Строка списка с ARIA-семантикой listbox/option и клавиатурным фокусом. */
export function EntityPickerOption({
  selected = false,
  onSelect,
  children,
  className,
  ...props
}: Omit<ComponentProps<'button'>, 'onSelect' | 'type'> & {
  selected?: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      tabIndex={-1}
      onClick={onSelect}
      className={cn(entityPickerRowClass(selected), className)}
      {...props}
    >
      {children}
    </button>
  );
}

export function EntityPickerPopover({
  open,
  onOpenChange,
  trigger,
  width = 'field',
  searchValue,
  onSearchChange,
  searchPlaceholder,
  searchAriaLabel,
  triggerAriaLabel,
  header,
  isLoading = false,
  isError = false,
  onRetry,
  isEmpty = false,
  emptyText,
  footer,
  children,
  className,
  listClassName,
  listRole = 'listbox',
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Кнопка/чип-триггер: поповер привязывается к его ширине (`field`). */
  trigger: ReactNode;
  width?: EntityPickerWidth;
  /** Управляемый поиск: оболочка рисует строку и фильтрует потребитель. */
  searchValue?: string;
  onSearchChange?: (value: string) => void;
  searchPlaceholder?: string;
  /** Доступное имя поля поиска (по умолчанию совпадает с плейсхолдером). */
  searchAriaLabel?: string;
  /** Доступное имя кнопки-триггера: aria-label собственного ребёнка важнее. */
  triggerAriaLabel?: string;
  /** Закреплённая шапка над поиском (например, «назад к проектам»). */
  header?: ReactNode;
  /** Загрузка списка (показывает индикатор вместо ложного «Ничего не найдено», W16-29). */
  isLoading?: boolean;
  /** Ошибка загрузки списка (показывает сообщение и кнопку «Повторить», W16-29). */
  isError?: boolean;
  /** Повторный запрос при ошибке загрузки. */
  onRetry?: () => void;
  /** Пустой результат — заглушка внутри той же фиксированной высоты. */
  isEmpty?: boolean;
  emptyText?: string;
  /** Футер действия снизу (например, «Создать»). */
  footer?: ReactNode;
  /** Строки списка — `EntityPickerOption`. */
  children: ReactNode;
  className?: string;
  /** Переопределение классов контейнера списка (например, автовысота для коротких списков без поиска). */
  listClassName?: string;
  /** ARIA-роль контейнера списка: `'none'` отключает внешний `listbox`, когда внутри каскадное меню со своими `listbox` (#1661). */
  listRole?: 'listbox' | 'none';
}) {
  const listRef = useRef<HTMLDivElement>(null);

  // Клавиатура listbox: обработчик висит на всём контенте, поэтому стрелки
  // работают и из поля поиска (autoFocus), а не только с уже
  // сфокусированной строки. ↓ из поиска — первая строка, ↑ — последняя;
  // Tab доходит до самого listbox (tabIndex=0) и дальше не теряется.
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    // Пока список грузится, клавиатурный выбор заблокирован, чтобы не сработал
    // выбор устаревшей опции предыдущего запроса (#1968).
    if (isLoading) return;
    // Если фокус уже внутри конкретного `listbox` (например, подпопап каскада или секция
    // внегрупповых опций), двигаем его в пределах этого `listbox`; иначе при открытом
    // каскадном подпопапе отдаём приоритет его опциям, чтобы `ArrowDown` не прыгал в чужую секцию (#1661).
    const activeEl = document.activeElement as HTMLElement | null;
    const activeListbox = activeEl?.closest<HTMLElement>('[role="listbox"]');
    const scope =
      activeListbox && listRef.current?.contains(activeListbox)
        ? activeListbox
        : (listRef.current?.querySelector<HTMLElement>('[data-cascade-submenu]') ??
          listRef.current);
    const options = Array.from(scope?.querySelectorAll<HTMLElement>('[role="option"]') ?? []);
    if (options.length === 0) return;
    const target = event.target as HTMLElement;
    const inTextField =
      target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable;
    const current = options.indexOf(document.activeElement as HTMLElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      options[current < 0 ? 0 : Math.min(options.length - 1, current + 1)]?.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      options[current < 0 ? options.length - 1 : Math.max(0, current - 1)]?.focus();
    } else if ((event.key === 'Home' || event.key === 'End') && !inTextField) {
      // В поиске Home/End двигают каретку, а не фокус по списку.
      event.preventDefault();
      options[event.key === 'Home' ? 0 : options.length - 1]?.focus();
    } else if (event.key === 'Enter' && current >= 0) {
      event.preventDefault();
      options[current]?.click();
    }
  }

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild aria-haspopup="listbox" aria-label={triggerAriaLabel}>
        {trigger}
      </PopoverTrigger>
      <PopoverContent
        align="start"
        collisionPadding={8}
        onKeyDown={onKeyDown}
        className={cn(
          // Клип по вьюпорту и доступной высоте: на низком экране список
          // ужимается внутри available-height, а не уходит за край (#1195).
          'flex max-h-(--radix-popover-content-available-height) max-w-[calc(100vw-1rem)] flex-col overflow-hidden p-0',
          width === 'inline' ? 'w-[22rem]' : 'w-(--radix-popover-trigger-width) min-w-0',
          className,
        )}
      >
        {header ? <div className="shrink-0 border-b border-border p-2">{header}</div> : null}
        {onSearchChange ? (
          <div className="shrink-0 border-b border-border p-2">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-[0.8rem] -translate-y-1/2 text-muted-foreground" />
              <Input
                value={searchValue ?? ''}
                onChange={(event) => onSearchChange(event.target.value)}
                placeholder={searchPlaceholder}
                aria-label={searchAriaLabel ?? searchPlaceholder}
                className="h-[1.8rem] pl-8 text-sm"
                autoFocus
              />
            </div>
          </div>
        ) : null}
        <div
          ref={listRef}
          role={listRole === 'none' ? undefined : listRole}
          aria-busy={isLoading || undefined}
          tabIndex={0}
          // Фиксированная высота — фильтрация и пустой результат не меняют
          // габарит поповера (канон оверлеев, #1195); для коротких списков без поиска
          // допускается автовысота через `listClassName` (#1939).
          className={cn(
            'flex h-[16rem] min-h-0 flex-col gap-0.5 overflow-y-auto p-1.5 outline-none',
            listClassName,
          )}
          data-no-scrollbar
        >
          {isLoading ? (
            <div
              role="status"
              aria-label={ui.common.loading}
              className="flex h-full items-center justify-center"
            >
              <Spinner className="size-4 text-muted-foreground" />
            </div>
          ) : isError ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 px-3 text-center">
              <p className="text-xs text-muted-foreground">{ui.common.loadError}</p>
              {onRetry ? (
                <Button type="button" variant="ghost" size="sm" onClick={onRetry}>
                  {ui.common.retry}
                </Button>
              ) : null}
            </div>
          ) : isEmpty ? (
            <p className="px-2 py-3 text-center text-xs text-muted-foreground">{emptyText}</p>
          ) : (
            children
          )}
        </div>
        {footer ? <div className="shrink-0 border-t border-border p-2">{footer}</div> : null}
      </PopoverContent>
    </Popover>
  );
}
