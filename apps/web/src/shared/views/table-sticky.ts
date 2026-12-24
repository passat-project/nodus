import { useMemo, useRef, type CSSProperties, type RefObject } from 'react';
import { cn } from '@nodus/ui/lib/utils';

import { useBoardEdgeScroll } from '../ui/board/use-board-edge-scroll.js';
import { uiPx } from '../ui/ui-scale.js';
import { LEADING_COL_W } from './row-menu.js';

/**
 * Геометрия и стили многоколоночного закрепления слева (`sticky`) и переноса
 * текста для всех таблиц портала (`DataTable`, `StructureTab`, `TaskList`,
 * `ProjectTaskList`, #1836).
 *
 * Модель AG Grid / MUI X Data Grid / Excel:
 * - по умолчанию ничего самовольно не закрепляется (ни случайный «Шифр», ни «№»);
 * - пользователь закрепляет конкретные колонки (ПКМ по заголовку или булавка
 *   в шестерёнке); закреплённые собираются слева, а при откреплении возвращаются
 *   на своё прежнее место (`order` не затирается);
 * - аварийная защита узкого экрана: закреплённая зона всегда оставляет справа
 *   минимум `MIN_SCROLL_VIEWPORT_PX` (200 px) для просмотра остальных колонок;
 * - непрозрачная подложка `bg-card` + псевдоэлементы `before:` перекрывают
 *   левый `px-4` и все межколоночные зазоры `gap-3`, без просвечивания.
 */

/** Минимальная ширина свободной прокручиваемой области справа от закреплённых колонок, px. */
export const MIN_SCROLL_VIEWPORT_PX = 200;

/** Отступ строки слева (`px-4`) и межколоночный зазор (`gap-3`), экранные px. */
export const TABLE_ROW_PAD_X = uiPx(16);
export const TABLE_GRID_GAP = uiPx(12);

/** Смещение первой ячейки после ведущей (`px-4 + LEADING_COL_W + gap-3`). */
export const FIRST_COL_STICKY_LEFT = TABLE_ROW_PAD_X + LEADING_COL_W + TABLE_GRID_GAP;

/** Вычисленная геометрия закреплённой зоны слева. */
export interface StickyColumnsLayout {
  /** Закреплена хотя бы одна колонка данных (и таблица шире окна). */
  active: boolean;
  /** Смещение `left` (px) для каждой реально закреплённой колонки данных по `id`. */
  leftById: Readonly<Record<string, number>>;
  /** ID закреплённых пользователем колонок, которые временно не поместились в лимит ширины экрана. */
  overflowedIds: Readonly<Record<string, true>>;
  /** ID самой правой закреплённой колонки (на ней рисуется вертикальный шов при скролле). */
  lastPinnedId: string | null;
  /** Таблица прокручена вправо и нужен визуальный разделитель справа от закреплённой зоны. */
  showDivider: boolean;
  /** Суммарная ширина закреплённой зоны от левого края (для `insetLeft` в EdgeHints). */
  pinnedWidthPx: number;
  /** Смещение доп. служебной колонки (графа дерева задач) после ведущей, или `null`. */
  extraLeadingLeft: number | null;
}

export const EMPTY_STICKY_LAYOUT: StickyColumnsLayout = {
  active: false,
  leftById: {},
  overflowedIds: {},
  lastPinnedId: null,
  showDivider: false,
  pinnedWidthPx: 0,
  extraLeadingLeft: null,
};

/** Вычисляет геометрию закреплённых колонок слева (поддерживает 1..N колонок). */
export function computeStickyColumnsLayout({
  fields,
  viewportWidth,
  hasOverflow,
  scrolledLeft,
  extraLeadingWidthPx = 0,
}: {
  fields: readonly { id: string; width?: number; pinned?: boolean }[];
  viewportWidth: number;
  hasOverflow: boolean;
  scrolledLeft: boolean;
  /** Ширина доп. служебной колонки между ведущей и данными (граф дерева задач, px). */
  extraLeadingWidthPx?: number;
}): StickyColumnsLayout {
  if (!hasOverflow) return EMPTY_STICKY_LAYOUT;

  const pinnedFields = fields.filter((f) => f.pinned);
  if (pinnedFields.length === 0) return EMPTY_STICKY_LAYOUT;

  const maxPinnedRight =
    viewportWidth > 0
      ? Math.max(0, viewportWidth - MIN_SCROLL_VIEWPORT_PX)
      : Number.POSITIVE_INFINITY;

  const extraOffset = extraLeadingWidthPx > 0 ? extraLeadingWidthPx + TABLE_GRID_GAP : 0;
  let cursorLeft = FIRST_COL_STICKY_LEFT + extraOffset;
  const leftById: Record<string, number> = {};
  const overflowedIds: Record<string, true> = {};
  let lastPinnedId: string | null = null;
  let overflowed = false;

  for (const field of pinnedFields) {
    const colW = Math.round(field.width ?? uiPx(120));
    if (colW <= 0) continue;
    const nextRight = cursorLeft + colW;
    if (overflowed || nextRight > maxPinnedRight) {
      overflowed = true;
      overflowedIds[field.id] = true;
      continue;
    }
    leftById[field.id] = cursorLeft;
    lastPinnedId = field.id;
    cursorLeft = nextRight + TABLE_GRID_GAP;
  }

  if (!lastPinnedId) {
    return Object.keys(overflowedIds).length > 0
      ? { ...EMPTY_STICKY_LAYOUT, overflowedIds }
      : EMPTY_STICKY_LAYOUT;
  }

  return {
    active: true,
    leftById,
    overflowedIds,
    lastPinnedId,
    showDivider: scrolledLeft,
    pinnedWidthPx: cursorLeft - TABLE_GRID_GAP,
    extraLeadingLeft: extraLeadingWidthPx > 0 ? FIRST_COL_STICKY_LEFT : null,
  };
}

/** Хук закреплённых колонок для всех таблиц портала (#1836). */
export function useStickyColumns({
  fields,
  viewportWidth,
  room,
  extraLeadingWidthPx = 0,
}: {
  fields: readonly { id: string; width?: number; pinned?: boolean }[];
  viewportWidth: number;
  room: { left: boolean; right: boolean };
  extraLeadingWidthPx?: number;
}): StickyColumnsLayout {
  const hasOverflow = room.left || room.right;
  const scrolledLeft = room.left;
  return useMemo(
    () =>
      computeStickyColumnsLayout({
        fields,
        viewportWidth,
        hasOverflow,
        scrolledLeft,
        extraLeadingWidthPx,
      }),
    [fields, viewportWidth, hasOverflow, scrolledLeft, extraLeadingWidthPx],
  );
}

/**
 * Единая связка горизонтального скролла (`useBoardEdgeScroll`: Shift+wheel,
 * автопрокрутка у края, кнопки-стрелки) и многоколоночного закрепления слева
 * (`useStickyColumns`) для всех 4 таблиц портала (#1836).
 */
export function useTableScrollAndSticky({
  containerRef,
  fields,
  mounted,
  extraLeadingWidthPx = 0,
}: {
  containerRef: RefObject<HTMLDivElement | null>;
  fields: readonly { id: string; width?: number; pinned?: boolean }[];
  mounted: boolean;
  extraLeadingWidthPx?: number;
}) {
  const stickyInsetLeftRef = useRef(0);
  const edge = useBoardEdgeScroll(containerRef, {
    pan: false,
    mounted,
    insetLeft: stickyInsetLeftRef,
  });
  const stickyLayout = useStickyColumns({
    fields,
    viewportWidth: edge.viewportWidth,
    room: edge.room,
    extraLeadingWidthPx,
  });
  stickyInsetLeftRef.current = stickyLayout.pinnedWidthPx;
  return { edge, stickyLayout };
}

/** CSS-классы для режима многострочного переноса текста в ячейках (`wrapText`). */
export const TABLE_WRAP_CELL_CLASS =
  'py-2 [&_.truncate]:whitespace-normal [&_.truncate]:break-words [&_.truncate]:overflow-visible';

/** Inline-стили смещения закреплённой ведущей ячейки. */
export const STICKY_LEADING_STYLE: CSSProperties = { left: TABLE_ROW_PAD_X };

/**
 * Классы закреплённой ведущей ячейки (чекбокс + меню) с непрозрачным фоном
 * и подложкой `before:` на левый отступ `px-4`.
 */
export function stickyLeadingClass({
  surface = 'row',
  isSelected = false,
}: {
  surface?: 'header' | 'row' | 'muted-row';
  isSelected?: boolean;
}): string {
  return cn(
    'sticky bg-card',
    surface === 'header' ? 'z-20 h-full' : 'z-[3]',
    'before:pointer-events-none before:absolute before:inset-y-0 before:-left-4 before:-z-20 before:w-4 before:bg-card before:content-[""]',
    surface === 'muted-row' &&
      'after:pointer-events-none after:absolute after:inset-y-0 after:-left-4 after:right-0 after:-z-10 after:bg-muted/25 after:transition-colors after:content-[""] group-hover/row:after:bg-accent/30',
    surface === 'row' &&
      'after:pointer-events-none after:absolute after:inset-y-0 after:-left-4 after:right-0 after:-z-10 after:bg-transparent after:transition-colors after:content-[""] group-hover/row:after:bg-accent/40',
    surface !== 'header' && isSelected && 'after:bg-accent/50 group-hover/row:after:bg-accent/50',
  );
}

/**
 * Классы закреплённой колонки данных (или доп. служебной колонки графа)
 * с перекрытием зазора `gap-3` слева и единым вертикальным швом на последней
 * закреплённой колонке при горизонтальной прокрутке.
 */
export function stickyPinnedColClass({
  surface = 'row',
  isSelected = false,
  showDivider = false,
}: {
  surface?: 'header' | 'row' | 'muted-row';
  isSelected?: boolean;
  showDivider?: boolean;
}): string {
  return cn(
    'sticky overflow-visible bg-card',
    surface === 'header' ? 'z-20 h-full' : 'z-[3]',
    'before:pointer-events-none before:absolute before:inset-y-0 before:-left-3 before:-z-20 before:w-3 before:bg-card before:content-[""]',
    surface === 'muted-row' &&
      'after:pointer-events-none after:absolute after:inset-y-0 after:-left-3 after:right-0 after:-z-10 after:bg-muted/25 after:transition-colors after:content-[""] group-hover/row:after:bg-accent/30',
    surface === 'row' &&
      'after:pointer-events-none after:absolute after:inset-y-0 after:-left-3 after:right-0 after:-z-10 after:bg-transparent after:transition-colors after:content-[""] group-hover/row:after:bg-accent/40',
    surface !== 'header' && isSelected && 'after:bg-accent/50 group-hover/row:after:bg-accent/50',
    showDivider && 'border-r border-border/70',
  );
}
