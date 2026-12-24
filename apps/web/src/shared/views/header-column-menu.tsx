import type { PointerEvent, ReactNode } from 'react';
import { ArrowDown, ArrowUp, EyeOff, MoveHorizontal, Pin, PinOff, RotateCcw } from 'lucide-react';
import { ui, VIEW_FIELD_MAX_WIDTH, type ViewSort } from '@nodus/contracts';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@nodus/ui/components/context-menu';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';

import { uiPx } from '../ui/ui-scale.js';
import { ColumnResizer, type ColumnResizeOptions } from './column-resizer.js';
import { stickyPinnedColClass, type StickyColumnsLayout } from './table-sticky.js';
import type { FieldDef, ViewField } from './use-view-fields.js';

export type HeaderField = ViewField<FieldDef> & { sortValue?: unknown };

/**
 * Контекстное меню (ПКМ) заголовка колонки таблицы (#1836, модель Excel / AG Grid):
 * закрепление/открепление конкретной колонки слева, автоподбор ширины по
 * содержимому, сброс ширин колонок и скрытие необязательной колонки.
 */
export function HeaderColumnMenu({
  pinned,
  locked,
  canPin,
  canAutoFit,
  hasManualWidths,
  onTogglePin,
  onAutoFit,
  onResetWidths,
  onHide,
  children,
}: {
  pinned: boolean;
  locked: boolean;
  canPin: boolean;
  canAutoFit: boolean;
  hasManualWidths: boolean;
  onTogglePin?: () => void;
  onAutoFit?: () => void;
  onResetWidths?: () => void;
  onHide?: () => void;
  children: ReactNode;
}) {
  const hasHide = !locked && onHide !== undefined;
  const hasAny = canPin || canAutoFit || onResetWidths !== undefined || hasHide;
  if (!hasAny) return <>{children}</>;

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className="w-56">
        {canPin && onTogglePin ? (
          <ContextMenuItem onSelect={onTogglePin}>
            {pinned ? (
              <PinOff className="size-3.5 text-muted-foreground" />
            ) : (
              <Pin className="size-3.5 text-primary" />
            )}
            <span>{pinned ? ui.common.unpinColumn : ui.common.pinColumn}</span>
          </ContextMenuItem>
        ) : null}
        {canAutoFit && onAutoFit ? (
          <ContextMenuItem onSelect={onAutoFit}>
            <MoveHorizontal className="size-3.5 text-muted-foreground" />
            <span>{ui.common.autoFitColumn}</span>
          </ContextMenuItem>
        ) : null}
        {onResetWidths ? (
          <ContextMenuItem disabled={!hasManualWidths} onSelect={onResetWidths}>
            <RotateCcw className="size-3.5 text-muted-foreground" />
            <span>{ui.common.resetColumnWidths}</span>
          </ContextMenuItem>
        ) : null}
        {hasHide ? (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={onHide}>
              <EyeOff className="size-3.5 text-muted-foreground" />
              <span>{ui.common.hideColumn}</span>
            </ContextMenuItem>
          </>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
}

/**
 * Ячейка заголовка колонки таблицы: булавка-индикатор закрепления, подпись,
 * стрелка сортировки, ручка ресайза и ПКМ-меню колонки (#1836). Вынесена из
 * `data-table-header.tsx` для соблюдения I5 (≤ 300 строк).
 */
export function HeaderFieldCell({
  field,
  index,
  isLast,
  sort,
  sortable,
  stickyLayout,
  padLeft,
  hasManualWidths,
  onPointerDown,
  onCycleSort,
  onTogglePin,
  onResetWidths,
  onHideColumn,
  onResizeStart,
  onResize,
  onResizeEnd,
  onAutoFit,
}: {
  field: HeaderField;
  index: number;
  isLast: boolean;
  sort?: ViewSort;
  sortable: boolean;
  stickyLayout?: StickyColumnsLayout;
  padLeft?: number;
  hasManualWidths: boolean;
  onPointerDown: (e: PointerEvent<HTMLSpanElement>, field: HeaderField, index: number) => void;
  onCycleSort: (fieldId: string) => void;
  onTogglePin?: (fieldId: string) => void;
  onResetWidths?: () => void;
  onHideColumn?: (fieldId: string) => void;
  onResizeStart?: (fieldId: string) => void;
  onResize: (fieldId: string, width: number, options?: ColumnResizeOptions) => void;
  onResizeEnd?: (fieldId: string, width: number | null, options?: ColumnResizeOptions) => void;
  onAutoFit: (fieldId: string, minWidth: number, maxWidth: number) => void;
}) {
  const sorted = sort?.field === field.id ? sort.dir : undefined;
  const stickyLeft = stickyLayout?.active ? stickyLayout.leftById[field.id] : undefined;
  const isStickyCol = stickyLeft !== undefined;
  const isLastSticky = isStickyCol && stickyLayout?.lastPinnedId === field.id;
  const isPinOverflowed = Boolean(field.pinned && stickyLayout?.overflowedIds[field.id]);
  const cellStyle = isStickyCol
    ? { left: stickyLeft, ...(padLeft ? { paddingLeft: padLeft } : {}) }
    : padLeft
      ? { paddingLeft: padLeft }
      : undefined;

  return (
    <HeaderColumnMenu
      pinned={Boolean(field.pinned)}
      locked={Boolean(field.locked)}
      canPin={onTogglePin !== undefined}
      canAutoFit={field.width !== undefined}
      hasManualWidths={hasManualWidths}
      onTogglePin={onTogglePin ? () => onTogglePin(field.id) : undefined}
      onAutoFit={
        field.width !== undefined
          ? () => onAutoFit(field.id, uiPx(field.minWidth ?? 48), VIEW_FIELD_MAX_WIDTH)
          : undefined
      }
      onResetWidths={onResetWidths}
      onHide={onHideColumn && !field.locked ? () => onHideColumn(field.id) : undefined}
    >
      <span
        data-header-field={field.id}
        data-sticky-cell={isStickyCol ? '' : undefined}
        role="columnheader"
        tabIndex={sortable ? 0 : undefined}
        aria-sort={sorted ? (sorted === 'asc' ? 'ascending' : 'descending') : undefined}
        title={!sortable && field.group === 'attributes' ? ui.formulas.views.noSort : field.label}
        onPointerDown={(e) => onPointerDown(e, field, index)}
        onKeyDown={
          sortable
            ? (e) => {
                if (e.target !== e.currentTarget) return;
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onCycleSort(field.id);
                }
              }
            : undefined
        }
        className={cn(
          'relative flex min-w-0 cursor-grab items-center gap-1 select-none',
          field.align === 'center' && 'justify-center',
          field.align === 'end' && 'justify-end',
          sortable && 'hover:text-foreground',
          isStickyCol &&
            stickyPinnedColClass({
              surface: 'header',
              showDivider: isLastSticky && Boolean(stickyLayout?.showDivider),
            }),
        )}
        style={cellStyle}
      >
        {field.pinned && onTogglePin ? (
          <button
            type="button"
            aria-label={`${ui.common.unpinColumn}: ${field.label}`}
            title={isPinOverflowed ? ui.common.pinColumnOverflow : ui.common.unpinColumn}
            onPointerDown={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onTogglePin(field.id);
            }}
            className={cn(
              '-ml-0.5 flex size-4 shrink-0 cursor-pointer items-center justify-center rounded transition-colors hover:bg-accent',
              isPinOverflowed ? 'text-muted-foreground/65 hover:text-foreground' : 'text-primary',
            )}
          >
            <Pin className="size-3" strokeWidth={2} />
          </button>
        ) : null}
        <NodeLabel label={field.label} className="truncate" />
        {sorted === 'asc' ? <ArrowUp className="size-3 shrink-0 text-foreground" /> : null}
        {sorted === 'desc' ? <ArrowDown className="size-3 shrink-0 text-foreground" /> : null}
        {field.width !== undefined ? (
          <ColumnResizer
            width={field.width}
            minWidth={uiPx(field.minWidth ?? 48)}
            maxWidth={VIEW_FIELD_MAX_WIDTH}
            isLast={isLast}
            isSticky={isLastSticky}
            isPinned={isStickyCol}
            onResizeStart={onResizeStart ? () => onResizeStart(field.id) : undefined}
            onResize={(w, opts) => onResize(field.id, w, opts)}
            onResizeEnd={onResizeEnd ? (w, opts) => onResizeEnd(field.id, w, opts) : undefined}
            onAutoFit={() => onAutoFit(field.id, uiPx(field.minWidth ?? 48), VIEW_FIELD_MAX_WIDTH)}
          />
        ) : null}
      </span>
    </HeaderColumnMenu>
  );
}
