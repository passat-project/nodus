import { Fragment, useRef, useState, type ReactNode } from 'react';
import { ChevronUp, Loader2, Lock } from 'lucide-react';
import { ui } from '@nodus/contracts';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@nodus/ui/components/tooltip';
import { cn } from '@nodus/ui/lib/utils';

import { useActionBarCompact } from '../ui/entity-card/action-bar-compact.js';
import { useIsMobile } from '../lib/use-mobile.js';
import { AdaptiveSheet } from '../ui/adaptive-sheet.js';
import { MobileSlotSheetRow } from './process-slot-mobile-row.js';
import { ProcessSlotRow } from './process-slot-row.js';

export { MobileSlotSheetRow };

/** Одна кнопка слота панели: переход или действие без смены статуса. */
export interface ProcessSlotItem {
  id: string;
  name: string;
  icon: ReactNode;
  /** Кнопка заблокирована гейтом: видна, помечена, объясняет причину. */
  blocked?: boolean;
  /** Человеческий текст причины («Не хватает: …») — в Tooltip при наведении (и под строкой в мобильной шторке). */
  blockedText?: string;
  running?: boolean;
  title?: string;
  /** Показ `menu`: в списке слота — в конце, под разделителем (решение 16.11). */
  rare?: boolean;
  /** Коллективная кнопка: готовая составная кнопка (кольцо + название). */
  pressNode?: ReactNode;
  /** Подсветка связи на схеме маршрута при наведении/фокусе на кнопку (#856). */
  onHoverChange?: (hovered: boolean) => void;
  onSelect: () => void;
}

const focusRing =
  'outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring/30';

/** Высота ряда одна у всех кнопок панели (h-9 = 45px при --ui-scale 1.25). */
const base =
  'inline-flex h-9 items-center gap-2 border border-transparent px-3 text-sm font-medium transition-colors';

/**
 * Слот панели кнопок карточки (решение владельца 16.11.2026): ровно один
 * слот — «главная», «второстепенные» или «действия». Меню «⋯» в панели нет.
 *
 * - одна кнопка в слоте — обычная кнопка, без стрелки;
 * - несколько — первая по порядку нажимается сразу, рядом стрелка вверх
 *   открывает список остальных;
 * - кнопки с показом `menu` (редкие и опасные) стоят в том же списке в конце,
 *   под разделителем; значение `display` в данных не меняется;
 * - заблокированная кнопка в списке помечена замочком слева и показывает
 *   полную причину в Tooltip при наведении, не раздувая ширину поповера (#2089).
 */
export function ProcessButtonSlot({
  items,
  main = false,
  slotLabel,
}: {
  items: readonly ProcessSlotItem[];
  /** Залитая кнопка слота (главная). */
  main?: boolean;
  slotLabel: string;
}) {
  const isMobile = useIsMobile();
  const compact = useActionBarCompact();
  const [sheetOpen, setSheetOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const groupRef = useRef<HTMLDivElement>(null);
  // Ширина меню синхронизируется с полной шириной split-кнопки (как на канбане, #1360),
  // чтобы поповер не торчал влево с пустым полем справа, сохраняя высоту кнопок h-9.
  const [menuWidth, setMenuWidth] = useState<number | undefined>(undefined);

  const handleMenuOpenChange = (nextOpen: boolean) => {
    if (nextOpen && groupRef.current) {
      const width = Math.round(groupRef.current.getBoundingClientRect().width);
      if (width > 0) setMenuWidth(width);
    }
    setMenuOpen(nextOpen);
  };

  const ordered = [...items.filter((item) => !item.rare), ...items.filter((item) => item.rare)];
  if (ordered.length === 0) return null;
  const [first, ...rest] = ordered;
  if (ordered.length === 1 && first) {
    return first.pressNode ? (
      <>{first.pressNode}</>
    ) : (
      <SlotButton item={first} main={main} compact={compact} isMobile={isMobile} />
    );
  }
  if (!first) return null;

  const firstRareIndex = rest.findIndex((item) => item.rare);

  if (isMobile) {
    return (
      <>
        {/* min-w-0 (#1356): мобильный слот тоже не вылезает за ширину контейнера. */}
        <div className="inline-flex min-w-0 items-stretch" role="group" aria-label={slotLabel}>
          {first.pressNode ?? <SlotButton item={first} main={main} attached isMobile={isMobile} />}
          <button
            type="button"
            aria-label={slotLabel}
            aria-expanded={sheetOpen}
            title={slotLabel}
            onClick={() => setSheetOpen(true)}
            className={cn(
              'inline-flex h-9 w-8 shrink-0 items-center justify-center rounded-r-md border border-transparent text-muted-foreground active:bg-accent',
              focusRing,
            )}
          >
            <ChevronUp className="size-3.5" strokeWidth={1.75} />
          </button>
        </div>
        <AdaptiveSheet open={sheetOpen} onOpenChange={setSheetOpen} title={slotLabel}>
          <div className="flex flex-col gap-0.5 p-2">
            {rest.map((item, index) => (
              <Fragment key={item.id}>
                {index === firstRareIndex && firstRareIndex > 0 ? (
                  <div className="my-1 h-px bg-border" />
                ) : null}
                <MobileSlotSheetRow item={item} onClose={() => setSheetOpen(false)} />
              </Fragment>
            ))}
          </div>
        </AdaptiveSheet>
      </>
    );
  }

  return (
    <DropdownMenu open={menuOpen} onOpenChange={handleMenuOpenChange}>
      <div
        ref={groupRef}
        data-bar-slot={main ? 'primary' : 'secondary'}
        className={cn(
          // overflow-hidden + min-w-[4rem] (#2067): фон и иконка вторичной split-кнопки
          // никогда не сжимаются меньше квадрата иконки (`w-9`) + стрелки (`w-7`) и не ломаются.
          // При внешнем блокере (#1441) обе половины split-кнопки в едином спокойном тоне без opacity-50.
          'inline-flex items-stretch overflow-hidden rounded-md',
          main || compact ? 'shrink-0' : 'min-w-[4rem]',
          !first.pressNode &&
            (first.blocked
              ? 'border border-border/80 bg-muted/40'
              : main
                ? 'bg-primary'
                : 'bg-muted/50'),
        )}
        role="group"
        aria-label={slotLabel}
      >
        {first.pressNode ?? (
          <SlotButton item={first} main={main} compact={compact} attached isMobile={isMobile} />
        )}
        <DropdownMenuTrigger
          aria-label={slotLabel}
          title={slotLabel}
          className={cn(
            // Единый силуэт split-кнопки без наружной рамки, с тонкой
            // вертикальной линией-разделителем между действием и стрелкой
            // (как на карточках канбана; решение владельца 07.12).
            'group/slot inline-flex h-9 w-7 shrink-0 items-center justify-center rounded-r-md border-y border-r border-l border-transparent transition-colors',
            first.blocked
              ? 'h-[calc(2.25rem-2px)] border-l-border/70 text-muted-foreground hover:bg-muted/70 hover:text-foreground data-[state=open]:bg-muted/70 data-[state=open]:text-foreground'
              : main
                ? 'border-l-primary-foreground/20 text-primary-foreground hover:bg-primary-hover data-[state=open]:bg-primary-hover'
                : 'border-l-border/70 text-muted-foreground hover:bg-accent hover:text-foreground data-[state=open]:bg-accent data-[state=open]:text-foreground',
            focusRing,
          )}
        >
          <ChevronUp
            className="size-3.5 transition-transform duration-150 group-data-[state=open]/slot:rotate-180"
            strokeWidth={1.75}
          />
        </DropdownMenuTrigger>
      </div>
      <DropdownMenuContent
        align="end"
        side="top"
        sideOffset={4}
        style={{
          ...(menuWidth ? { minWidth: `${menuWidth}px` } : {}),
          borderRadius: 'var(--radius-md)',
        }}
        className={cn(PROCESS_SPLIT_MENU_CLASS, !menuWidth && 'min-w-36')}
      >
        <div className="flex flex-col">
          {rest.map((item, index) => {
            const isRareBoundary = index === firstRareIndex && firstRareIndex > 0;
            return (
              <Fragment key={item.id}>
                {isRareBoundary ? (
                  <DropdownMenuSeparator className="mx-0 my-0 bg-border/80" />
                ) : index > 0 ? (
                  <DropdownMenuSeparator className="mx-0 my-0 bg-border/40" />
                ) : null}
                <ProcessSlotRow item={item} />
              </Fragment>
            );
          })}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Кнопка слота (одиночная или левая часть сдвоенной): при внешнем блокере
 *  показывает замочек слева и дизайн-системный тултип без opacity-50 (#1441). */
function SlotButton({
  item,
  main,
  compact = false,
  attached = false,
  isMobile,
}: {
  item: ProcessSlotItem;
  main: boolean;
  compact?: boolean;
  attached?: boolean;
  isMobile: boolean;
}) {
  const tooltipText = item.blocked && item.blockedText ? item.blockedText : null;
  const iconOnly = compact && !main;
  const button = (
    <button
      type="button"
      disabled={Boolean(item.running)}
      data-action-primary={main ? '' : undefined}
      data-bar-slot={attached ? undefined : main ? 'primary' : 'secondary'}
      aria-busy={item.running || undefined}
      data-blocked={item.blocked || undefined}
      aria-label={item.name}
      title={tooltipText ? undefined : (item.title ?? item.name)}
      onClick={() => {
        if (!item.running) item.onSelect();
      }}
      onMouseEnter={() => item.onHoverChange?.(true)}
      onMouseLeave={() => item.onHoverChange?.(false)}
      onFocus={() => item.onHoverChange?.(true)}
      onBlur={() => item.onHoverChange?.(false)}
      className={cn(
        base,
        // Главная кнопка неприкосновенна на десктопе (#1539): полная подпись,
        // без сжатия и обрезки — минимальная ширина панели считается по ней.
        // На мобильном (ряд с «Ещё») длинное название усекается, чтобы не
        // выталкивать соседние кнопки за край экрана.
        main && (isMobile ? 'min-w-0' : 'shrink-0'),
        !main && (iconOnly ? 'w-9 shrink-0 justify-center gap-0 px-0' : 'min-w-9 overflow-hidden'),
        // Вторичная кнопка не сжимается ниже квадрата иконки `w-9` (#2067):
        // при нехватке ширины сжимается только `.truncate`, без наезда на фон и иконку.
        attached ? 'rounded-l-md' : 'rounded-md',
        'disabled:cursor-wait disabled:opacity-70',
        item.blocked
          ? attached
            ? 'h-[calc(2.25rem-2px)] text-muted-foreground hover:bg-muted/70 hover:text-foreground'
            : 'border-border/80 bg-muted/40 text-muted-foreground hover:bg-muted/70 hover:text-foreground'
          : main
            ? 'bg-primary text-primary-foreground hover:bg-primary-hover'
            : 'text-muted-foreground hover:bg-accent hover:text-foreground',
        focusRing,
      )}
    >
      {item.running ? (
        <Loader2 className="size-4 shrink-0 animate-spin" strokeWidth={1.75} />
      ) : item.blocked ? (
        <Lock data-slot-lock="" className="size-4 shrink-0" strokeWidth={1.75} />
      ) : (
        item.icon
      )}
      {iconOnly ? null : (
        <span
          className={cn(
            'whitespace-nowrap',
            (isMobile || !main) && 'min-w-0 truncate',
            !main && 'max-w-64',
          )}
        >
          {item.name}
        </span>
      )}
    </button>
  );

  if (!tooltipText) return button;
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>{button}</TooltipTrigger>
        <TooltipContent side="top" sideOffset={6}>
          {tooltipText}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/** Базовый класс выпадающего меню split-кнопки (ширина задаётся по группе, без p-1 и rounded-xl, #1360). */
const PROCESS_SPLIT_MENU_CLASS =
  'w-auto! min-w-0 max-w-[22rem] overflow-hidden rounded-md border border-border/80 bg-popover p-0 shadow-md ring-0';

/** Единый класс поповера для одиночных триггеров панели процессов (молния действий в диалоге маршрута). */
export const PROCESS_SLOT_MENU_CLASS = `${PROCESS_SPLIT_MENU_CLASS} min-w-44`;

/** Подпись слота для меню: одна на панель, без «Ещё ⋯». */
export const processSlotLabels = {
  secondary: ui.tasks.moreActions,
  actions: ui.tasks.actionsMenu,
} as const;
