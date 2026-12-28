import { useSortable } from '@dnd-kit/sortable';
import { ChevronDown, Plus } from 'lucide-react';
import { Link } from '@tanstack/react-router';
import { ui, type UnreadBuckets } from '@nodus/contracts';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@nodus/ui/components/context-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@nodus/ui/components/tooltip';
import { CountBadge } from '@nodus/ui/components/count-badge';
import { cn } from '@nodus/ui/lib/utils';

import type { NavModuleDef } from './nav-registry.js';
import { PriorityCountBadge, hasAnyUnread } from '../../shared/chat/priority-count-badge.js';
import { isDesktopShell } from '../../shared/desktop/desktop-bridge.js';
import {
  hasActiveTabRouterAdapter,
  navigateActiveTab,
} from '../../shared/lib/active-tab-router.js';
import { openInNewTab } from '../../shared/lib/tab-bridge.js';
import { uiPx } from '../../shared/ui/ui-scale.js';

/** Центр порта модуля (конец отвода). */
const PORT_X = uiPx(42);
/** Диаметр порта 7px (вердикт владельца 15.09.2026: 9px — «толстоваты»). */
export const PORT = 7;
/** Геометрия рядов: h-8 + gap-0.5 → шаг 34, центр первого ряда 16.
 *  Ряд = высота контрола 40px при масштабе 1.25 (вердикт раунда 4:
 *  ховер-плашка h-10=50px читалась «огромной» против сайдбаров enterprise
 *  28-40px и нашей же сетки контролов). */
export const ROW_STRIDE = uiPx(34);
export const ROW_CENTER = uiPx(16);

/** Маркер сепаратора «Скрытое» в черновике порядка (не id модуля). */
export const HIDDEN_SENTINEL = '__hidden__';

const monoLabel =
  'font-mono text-label-sm tracking-[0.14em] text-sidebar-foreground/50 uppercase hover:text-sidebar-foreground';

/** Ряды левой рейки (вынесены из node-rail, I5): ссылка модуля, порт,
 *  сортируемый ряд режима настройки, сепаратор «Скрытое», кнопка
 *  «Показать всё ▾». */

/** Обычный ряд-ссылка модуля (развёрнутая/схлопнутая рейка, тултип). */
export function RailRowLink({
  module: m,
  collapsed,
  active,
  badge,
  unread,
}: {
  module: NavModuleDef;
  collapsed: boolean;
  active: boolean;
  badge?: number;
  /** Приоритетный счётчик мессенджера (`important` красный / `normal` серый / `quiet` точка). */
  unread?: UnreadBuckets;
}) {
  // На главной левой рейке тихая точка (`quiet`) не показывается — она живёт
  // только в правой полосе и внутри списков (решение владельца).
  // Важно: если у модуля передан `unread`, при нулевых срочных/важных/обычных
  // не проваливаемся в сырой `badge` (иначе `quiet: 1` рисовался голой цифрой).
  const railUnread =
    unread !== undefined
      ? { urgent: unread.urgent, important: unread.important, normal: unread.normal, quiet: 0 }
      : undefined;
  const hasUnreadModel = unread !== undefined;
  const showPriority = railUnread !== undefined && hasAnyUnread(railUnread);
  const showLegacyBadge = !hasUnreadModel && badge !== undefined && badge > 0;
  const isUrgent = (railUnread?.urgent ?? 0) > 0;
  const inShell = isDesktopShell();
  const link = (
    <Link
      to={m.to}
      data-rail-urgent={isUrgent ? 'true' : undefined}
      onClick={(event) => {
        // В десктопе левый клик без модификаторов ведёт АКТИВНУЮ вкладку,
        // сохраняя нативный `href` для среднего клика, Ctrl/Shift+ЛКМ и ПКМ (#1992).
        if (
          inShell &&
          hasActiveTabRouterAdapter() &&
          event.button === 0 &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.shiftKey &&
          !event.altKey
        ) {
          event.preventDefault();
          navigateActiveTab({ to: m.to });
        }
      }}
      className={cn(
        'relative flex h-8 items-center overflow-hidden rounded-md text-sm font-normal',
        'transition-[color,gap,padding,background-color] duration-300 ease-[cubic-bezier(0.4,0,0.2,1)]',
        'text-sidebar-foreground/80 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground',
        active && 'bg-sidebar-accent font-medium text-sidebar-accent-foreground',
        collapsed ? 'mx-3' : 'mr-2.5 ml-[3.25rem]',
        collapsed ? 'gap-0' : 'gap-2.5',
      )}
      style={{ paddingLeft: collapsed ? uiPx(11) : uiPx(8) }}
    >
      <m.icon data-rail-icon="" className="size-[1.125rem] shrink-0" strokeWidth={1.75} />
      <span
        data-rail-label=""
        className={cn(
          'truncate transition-[max-width,opacity] duration-300 ease-[cubic-bezier(0.4,0,0.2,1)]',
          collapsed ? 'max-w-0 opacity-0' : 'max-w-44 opacity-100',
        )}
      >
        {m.label}
      </span>
      <span
        className={cn(
          'ml-auto flex shrink-0 items-center pr-2 font-mono text-label-sm text-muted-foreground/80 tabular-nums',
          'transition-[max-width,opacity,padding] duration-300 ease-[cubic-bezier(0.4,0,0.2,1)]',
          collapsed ? 'max-w-0 pr-0 opacity-0' : 'max-w-14 opacity-100',
        )}
      >
        {showPriority ? (
          <PriorityCountBadge unread={railUnread} size="sm" />
        ) : showLegacyBadge ? (
          <CountBadge count={badge} size="sm" tone="muted" />
        ) : null}
      </span>
      {showPriority ? (
        <PriorityCountBadge
          unread={railUnread}
          size="xs"
          className={cn(
            'absolute top-0.5 right-0.5 transition-opacity duration-300',
            collapsed ? 'opacity-100' : 'opacity-0',
          )}
        />
      ) : showLegacyBadge ? (
        <CountBadge
          count={badge}
          size="xs"
          tone="muted"
          className={cn(
            'absolute top-0.5 right-0.5 rounded',
            'transition-opacity duration-300',
            collapsed ? 'opacity-100' : 'opacity-0',
          )}
        />
      ) : null}
    </Link>
  );
  // В десктоп-оболочке ПКМ по модулю заменяет нативное меню WebView2 (его
  // «Открыть ссылку» уводит в системный браузер) на фоновую вкладку портала —
  // паритет с подвкладками топбара (#1038, #1821). В браузере остаётся
  // штатное контекстное меню.
  const trigger = inShell ? <ContextMenuTrigger asChild>{link}</ContextMenuTrigger> : link;
  const row = collapsed ? (
    <Tooltip>
      <TooltipTrigger asChild>{trigger}</TooltipTrigger>
      <TooltipContent side="right">{m.label}</TooltipContent>
    </Tooltip>
  ) : (
    trigger
  );
  if (!inShell) return row;
  return (
    <ContextMenu>
      {row}
      <ContextMenuContent className="w-56">
        <ContextMenuItem onClick={() => openInNewTab(m.to, { focus: false })}>
          <Plus className="size-4" strokeWidth={1.75} />
          {ui.desktop.tabOpenInNew}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** Порт модуля по индексу ряда (декоративный, замеряется контуром). */
export function RailPort({
  module: m,
  index,
  active,
}: {
  module: NavModuleDef;
  index: number;
  active: boolean;
}) {
  return (
    <span
      data-module-port={m.to}
      data-active={active ? 'true' : undefined}
      aria-hidden
      className={cn(
        'pointer-events-none absolute rounded-full border transition-colors',
        active ? 'border-port bg-port shadow-[0_0_10px_var(--glow)]' : 'border-edge bg-transparent',
      )}
      style={{
        left: PORT_X - PORT / 2,
        top: ROW_CENTER + index * ROW_STRIDE - PORT / 2,
        width: PORT,
        height: PORT,
      }}
    />
  );
}

/** Ряд рейки в режиме настройки: весь ряд — ручка (движение только по Y). */
export function SortableRailRow({
  module: m,
  badge,
  dimmed,
}: {
  module: NavModuleDef;
  badge?: number;
  dimmed: boolean;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: m.id,
  });
  return (
    <div
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      aria-label={`${m.label} — ${ui.nav.dragToReorder}`}
      className={cn(
        'relative mr-2.5 ml-[3.25rem] flex h-8 cursor-grab items-center gap-2.5 overflow-hidden rounded-md pl-2 text-sm font-normal select-none',
        dimmed
          ? 'text-sidebar-foreground/40'
          : 'text-sidebar-foreground/80 hover:bg-sidebar-accent/70',
        isDragging && 'z-10 cursor-grabbing bg-sidebar-accent shadow-md',
      )}
      style={{
        transform: transform ? `translate3d(0, ${transform.y}px, 0)` : undefined,
        transition,
      }}
    >
      <m.icon className="size-[1.125rem] shrink-0" strokeWidth={1.75} />
      <span className="max-w-44 truncate">{m.label}</span>
      <span className="ml-auto shrink-0 pr-2 font-mono text-label-sm text-muted-foreground/80 tabular-nums">
        {badge ?? ''}
      </span>
    </div>
  );
}

/** Сепаратор «— Скрытое —» в ряду настройки: слот есть, не таскается
 *  (модули переносятся ЧЕРЕЗ него — за сепаратором = скрытые). */
export function HiddenSentinelRow() {
  const { setNodeRef } = useSortable({ id: HIDDEN_SENTINEL, disabled: true });
  return (
    <div ref={setNodeRef} className="mx-3 flex h-8 items-center gap-2 select-none" aria-hidden>
      <span className="h-px flex-1 bg-sidebar-foreground/15" />
      <span className="font-mono text-label-sm tracking-[0.14em] text-sidebar-foreground/40 uppercase">
        {ui.nav.hiddenSection}
      </span>
      <span className="h-px flex-1 bg-sidebar-foreground/15" />
    </div>
  );
}

/** Сепаратор «— Скрытое —» в обычном режиме (между видимыми и скрытыми). */
export function HiddenDividerRow() {
  return (
    <div className="mx-3 my-1 flex items-center gap-2" aria-hidden>
      <span className="h-px flex-1 bg-sidebar-foreground/15" />
      <span className="font-mono text-label-sm tracking-[0.14em] text-sidebar-foreground/40 uppercase">
        {ui.nav.hiddenSection}
      </span>
      <span className="h-px flex-1 bg-sidebar-foreground/15" />
    </div>
  );
}

/** Кнопка «Показать всё ▾» / сворачивание скрытых (модель Битрикс24). */
export function ShowHiddenToggle({
  expanded,
  onToggle,
}: {
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className={cn('mr-3 ml-[3.25rem] flex h-8 items-center gap-2 rounded-md pl-2', monoLabel)}
    >
      <ChevronDown className={cn('size-3 transition-transform', expanded && 'rotate-180')} />
      {ui.common.showAll}
    </button>
  );
}
