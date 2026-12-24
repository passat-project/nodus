import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import type { ViewSort } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Checkbox } from '@nodus/ui/components/checkbox';
import { cn } from '@nodus/ui/lib/utils';

import {
  columnReorderShift,
  computeColumnLanding,
  measureColumnSlots,
  queryColumnElements,
  type ColumnSlotMetric,
} from './column-reorder.js';
import type { ColumnResizeOptions } from './column-resizer.js';
import { HeaderFieldCell, type HeaderField } from './header-column-menu.js';
import {
  STICKY_LEADING_STYLE,
  stickyLeadingClass,
  stickyPinnedColClass,
  type StickyColumnsLayout,
} from './table-sticky.js';

/** Порог отличия клика (сортировка) от начала перетаскивания, px. */
const DRAG_THRESHOLD = 6;

/**
 * Хедер канонической таблицы (вынесен из data-table, I5): «выбрать все» +
 * колонки с ТРЕМЯ жестами, не конфликтующими между собой (концепт #4):
 * — ПОРЯДОК (модель Битрикс24, вердикт владельца 15.09.2026): заголовок И
 *   ДАННЫЕ колонки едут ВМЕСТЕ 1:1 за курсором, строго по ГОРИЗОНТАЛИ;
 *   соседние разъезжаются трансформами, показывая место посадки; порядок
 *   фиксируется ОДИН раз на отпускании. Реализация — ручной pointer-drag
 *   с императивными translateX (БЕЗ перерисовок React покадрово: урок
 *   лагов первой версии — dnd-kit с arrayMove на каждое движение мыши
 *   пересоздавал всю таблицу; gotchas). Ресайз-ручка глушит pointerdown.
 * — СОРТИРОВКА: клик без движения (< 6px) по сортируемому полю — цикл ↑/↓
 *   (одна колонка, стрелка у лейбла), клавиатурно — Enter/Space, aria-sort.
 */
export function DataTableHeader({
  fields,
  sort,
  headerChecked,
  hasActions,
  style,
  inSheet = false,
  afterLeading,
  headerPaddingLeft,
  showSelection = true,
  stickyLayout,
  onToggleAll,
  onTogglePin,
  onResetWidths,
  hasManualWidths = false,
  onHideColumn,
  onResizeStart,
  onResize,
  onResizeEnd,
  onAutoFit,
  onCycleSort,
  onReorder,
  isSortable,
}: {
  fields: HeaderField[];
  sort?: ViewSort;
  headerChecked: boolean | 'indeterminate';
  hasActions: boolean;
  /** gridTemplateColumns — общий трек с строками (ведущая + px-колонки). */
  style: { gridTemplateColumns: string };
  inSheet?: boolean;
  afterLeading?: ReactNode;
  headerPaddingLeft?: Readonly<Record<string, number>>;
  showSelection?: boolean;
  /** Геометрия закреплённых слева колонок (#1836). */
  stickyLayout?: StickyColumnsLayout;
  onToggleAll: () => void;
  /** Закрепить или открепить конкретную колонку слева (ПКМ или клик по булавке). */
  onTogglePin?: (fieldId: string) => void;
  /** Сброс ширин колонок из ПКМ-меню заголовка. */
  onResetWidths?: () => void;
  hasManualWidths?: boolean;
  /** Скрыть необязательную колонку из ПКМ-меню заголовка. */
  onHideColumn?: (fieldId: string) => void;
  onResizeStart?: (fieldId: string) => void;
  onResize: (fieldId: string, width: number, options?: ColumnResizeOptions) => void;
  onResizeEnd?: (fieldId: string, width: number | null, options?: ColumnResizeOptions) => void;
  onAutoFit: (fieldId: string, minWidth: number, maxWidth: number) => void;
  onCycleSort: (fieldId: string) => void;
  /** Коммит порядка на отпускании: ПОЛНЫЙ порядок видимых полей. */
  onReorder: (ids: string[]) => void;
  /** Переопределение сортируемости (#435): ext-режим решает сервер —
   *  кликабельность колонки по карте полей списка, не по sortValue. */
  isSortable?: (field: HeaderField) => boolean;
}) {
  const headerRef = useRef<HTMLDivElement>(null);
  // Состояние живого перетаскивания (ref — перерисовок во время drag нет).
  const drag = useRef<{
    fieldId: string;
    fromIndex: number;
    startX: number;
    width: number;
    /** Снимок позиций всех заголовков на старте drag в экранных координатах `clientX`. */
    slots: ColumnSlotMetric[];
    active: boolean;
    lastDx: number;
    lastClientX: number;
    /** Текущий проецируемый слот (индекс БЕЗ активной), с гистерезисом. */
    landing: number;
  } | null>(null);

  /** Активная функция снятия глобальных слушателей и сброса стилей перетаскивания. */
  const cleanupDragRef = useRef<(() => void) | null>(null);

  useEffect(
    () => () => {
      cleanupDragRef.current?.();
    },
    [],
  );

  /** Колонка поля: хедер-ячейка + все ячейки данных (скролл-контейнер таблицы). */
  function columnEls(fieldId: string): HTMLElement[] {
    return queryColumnElements(headerRef.current?.parentElement ?? null, fieldId);
  }

  /** Обновляет целевой слот посадки перетаскиваемой колонки с адаптивным гистерезисом. */
  function updateLanding(d: NonNullable<typeof drag.current>, clientX: number) {
    d.landing = computeColumnLanding({
      pointerX: clientX,
      activeFieldId: d.fieldId,
      fromIndex: d.fromIndex,
      prevLanding: d.landing,
      dragWidth: d.width,
      fields,
      slots: d.slots,
      stickyIds: stickyLayout?.active ? stickyLayout.leftById : undefined,
    });
  }

  function setColTransform(fieldId: string, dx: number, isActive: boolean) {
    for (const el of columnEls(fieldId)) {
      el.style.transform = dx === 0 && !isActive ? '' : `translate3d(${dx}px, 0, 0)`;
      if (isActive) el.setAttribute('data-dragging-col', '');
      else el.removeAttribute('data-dragging-col');
    }
  }

  function onHeaderPointerDown(
    e: React.PointerEvent<HTMLSpanElement>,
    field: HeaderField,
    index: number,
  ) {
    if (e.button !== 0) return;
    const headerEl = headerRef.current;
    if (!headerEl) return;
    cleanupDragRef.current?.();
    const startX = e.clientX;
    const cells = [...headerEl.querySelectorAll<HTMLElement>('[data-header-field]')];
    const slots = measureColumnSlots(cells);
    const activeSlot = slots.find((s) => s.id === field.id);
    drag.current = {
      fieldId: field.id,
      fromIndex: index,
      startX,
      width: activeSlot?.width || (e.currentTarget as HTMLElement).offsetWidth,
      slots,
      active: false,
      lastDx: 0,
      lastClientX: startX,
      landing: index,
    };

    const onMove = (ev: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      if (ev.pointerType === 'mouse' && (ev.buttons & 1) === 0) {
        finish(true);
        return;
      }
      const dx = ev.clientX - startX;
      if (!d.active) {
        if (Math.abs(dx) < DRAG_THRESHOLD) return;
        d.active = true;
        headerEl.parentElement?.classList.add('nodus-coldrag');
        document.body.style.userSelect = 'none';
        document.body.style.cursor = 'grabbing';
      }
      d.lastDx = dx;
      d.lastClientX = ev.clientX;
      // Активная колонка — 1:1 за курсором (только X).
      setColTransform(d.fieldId, dx, true);
      // Посадка — шаг с гистерезисом; соседи разъезжаются под слот.
      updateLanding(d, ev.clientX);
      const landing = d.landing;
      for (const slot of d.slots) {
        if (slot.id === d.fieldId) continue;
        const j = fields.findIndex((f) => f.id === slot.id);
        if (j < 0) continue;
        const shift = columnReorderShift(j, d.fromIndex, landing, d.width);
        setColTransform(slot.id, shift, false);
      }
    };

    const finish = (commit: boolean, syncReset = false) => {
      const d = drag.current;
      drag.current = null;
      cleanupDragRef.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('blur', onCancel);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      const scope = headerEl.parentElement;
      scope?.classList.remove('nodus-coldrag');
      if (!d) return;
      if (!d.active) {
        // Клик без движения — сортировка (в ext-режиме #435 кликабельность
        // решает карта полей списка, а не sortValue реестра).
        const sortable = isSortable ? isSortable(field) : field.sortValue !== undefined;
        if (commit && sortable) onCycleSort(field.id);
        return;
      }
      if (commit && d.landing !== d.fromIndex) {
        // Посадка — проецируемый слот (с гистерезисом) на момент отпускания.
        const ids = fields.map((f) => f.id).filter((id) => id !== d.fieldId);
        ids.splice(d.landing, 0, d.fieldId);
        onReorder(ids);
      }
      if (syncReset) {
        for (const f of fields) setColTransform(f.id, 0, false);
        return;
      }
      // Трансформы снимаем ПОСЛЕ коммита React, до кадра — одна отрисовка.
      requestAnimationFrame(() => {
        for (const f of fields) setColTransform(f.id, 0, false);
      });
    };
    const onUp = () => finish(true);
    const onCancel = () => finish(false);
    cleanupDragRef.current = () => finish(false, true);

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('blur', onCancel);
  }

  return (
    <div
      ref={headerRef}
      role="row"
      className={cn(
        'sticky top-0 z-10 grid h-10 items-center gap-3 border-b border-border bg-card px-4',
        inSheet ? 'w-full' : 'w-max min-w-full',
      )}
      style={style}
    >
      {/* Транзишены разъезда соседних колонок — только в живом drag;
          активная колонка без транзишена (1:1 за курсором); sticky остаётся
          активным, чтобы закреплённые колонки и граф дерева не прыгали при scrollLeft > 0 (#1836). */}
      <style>{`
        .nodus-coldrag [data-header-field], .nodus-coldrag [data-cell-field] { transition: transform 160ms ease; }
        .nodus-coldrag [data-dragging-col]:not([data-sticky-cell]) { transition: none; position: relative; z-index: 2; }
        .nodus-coldrag [data-header-field][data-sticky-cell][data-dragging-col] { transition: none; z-index: 25; }
        .nodus-coldrag [data-cell-field][data-sticky-cell][data-dragging-col] { transition: none; z-index: 4; }
      `}</style>
      {/* «Выбрать все» (модель Битрикс24): indeterminate при частичном. */}
      <span
        role="columnheader"
        data-sticky-cell={stickyLayout?.active ? '' : undefined}
        style={stickyLayout?.active ? STICKY_LEADING_STYLE : undefined}
        className={cn(
          'flex items-center',
          stickyLayout?.active && stickyLeadingClass({ surface: 'header' }),
        )}
      >
        {showSelection ? (
          <Checkbox
            checked={headerChecked}
            onCheckedChange={onToggleAll}
            aria-label={ui.common.selectAll}
          />
        ) : null}
      </span>
      {afterLeading !== undefined ? (
        stickyLayout?.active && stickyLayout.extraLeadingLeft !== null ? (
          <span
            data-sticky-cell=""
            style={{ left: stickyLayout.extraLeadingLeft }}
            className={cn('flex items-center', stickyPinnedColClass({ surface: 'header' }))}
          >
            {afterLeading}
          </span>
        ) : (
          afterLeading
        )
      ) : null}
      {fields.map((field, index) => (
        <HeaderFieldCell
          key={field.id}
          field={field}
          index={index}
          isLast={index === fields.length - 1}
          sort={sort}
          sortable={isSortable ? isSortable(field) : field.sortValue !== undefined}
          stickyLayout={stickyLayout}
          padLeft={headerPaddingLeft?.[field.id]}
          hasManualWidths={hasManualWidths}
          onPointerDown={onHeaderPointerDown}
          onCycleSort={onCycleSort}
          onTogglePin={onTogglePin}
          onResetWidths={onResetWidths}
          onHideColumn={onHideColumn}
          onResizeStart={onResizeStart}
          onResize={onResize}
          onResizeEnd={onResizeEnd}
          onAutoFit={onAutoFit}
        />
      ))}
      {hasActions ? <span /> : null}
    </div>
  );
}
