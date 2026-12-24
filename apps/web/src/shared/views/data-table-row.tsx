import { memo, type ReactNode } from 'react';
import { ui } from '@nodus/contracts';
import { Checkbox } from '@nodus/ui/components/checkbox';
import { cn } from '@nodus/ui/lib/utils';

import { RowMenu, type RowMenuItem } from './row-menu.js';
import {
  STICKY_LEADING_STYLE,
  TABLE_WRAP_CELL_CLASS,
  stickyLeadingClass,
  stickyPinnedColClass,
  type StickyColumnsLayout,
} from './table-sticky.js';
import type { FieldDef, ViewField } from './use-view-fields.js';

/** Колонка канонической таблицы: поле реестра + рендер ячейки. */
export interface DataTableField<T> extends FieldDef {
  render: (row: T) => ReactNode;
  /** Значение для сортировки (концепт #4): задано → заголовок кликабелен
   *  (↑/↓); на бэке id поля = имя параметра `?sort=field:dir`. */
  sortValue?: (row: T) => string | number | null;
}

export interface DataTableRowProps<T> {
  row: T;
  /** Ключ строки — готовый: `rowKey(row)` вызывается один раз на рендер
   *  таблицы, а не в каждой строке (стабильный примитив для memo). */
  rowKey: string;
  isSelected: boolean;
  /** Журнал с массовыми действиями; без них выбор строк не предлагаем. */
  selectable: boolean;
  /** Можно ли выбрать конкретную строку (например, незаблокированные файлы #1238). */
  rowSelectable: boolean;
  fields: readonly ViewField<DataTableField<T>>[];
  gridTemplateColumns: string;
  /** Режим многострочного переноса текста в ячейках (#1836). */
  wrapText?: boolean;
  /** Геометрия закреплённых слева колонок (#1836). */
  stickyLayout?: StickyColumnsLayout;
  onOpenRow: (row: T, rowEl: HTMLElement) => void;
  onHoverRow?: (row: T) => void;
  onToggle: (key: string) => void;
  actions?: (row: T) => ReactNode;
  rowMenu?: (row: T) => RowMenuItem[];
  rowClassName?: string;
}

/**
 * Строка журнала, отдельная и мемоизированная (A6-4, #632, I5):
 * вынесена из `data-table.tsx`, чтобы `DataTable` оставалась компактной.
 * При `wrapText` строка растёт по содержимому (`min-h-12`) и отключает
 * `[content-visibility:auto]`, избегая скачков `scrollHeight` при переменной
 * высоте; при `stickyLayout.active` ведущая и закреплённые колонки прилипают
 * слева с непрозрачной подложкой и границей при прокрутке.
 */
function DataTableRowInner<T>({
  row,
  rowKey,
  isSelected,
  selectable,
  rowSelectable,
  fields,
  gridTemplateColumns,
  wrapText = false,
  stickyLayout,
  onOpenRow,
  onHoverRow,
  onToggle,
  actions,
  rowMenu,
  rowClassName,
}: DataTableRowProps<T>) {
  const stickyActive = stickyLayout?.active ?? false;

  return (
    <div
      role="row"
      tabIndex={0}
      onClick={(e) => onOpenRow(row, e.currentTarget)}
      onPointerEnter={() => onHoverRow?.(row)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpenRow(row, e.currentTarget);
        }
      }}
      className={cn(
        'group/row grid w-full cursor-pointer items-stretch gap-3 border-b border-border/60 px-4 transition-colors last:border-b-0 hover:bg-accent/40 focus-visible:outline-2 focus-visible:outline-ring',
        wrapText ? 'min-h-12' : 'h-12 [content-visibility:auto] [contain-intrinsic-size:auto_3rem]',
        rowClassName,
        isSelected && 'bg-accent/50',
      )}
      style={{ gridTemplateColumns }}
    >
      {/* Ведущая ячейка: чекбокс выбора + «шашка» меню (клики не всплывают до строки). */}
      <span
        role="cell"
        data-sticky-cell={stickyActive ? '' : undefined}
        style={stickyActive ? STICKY_LEADING_STYLE : undefined}
        className={cn(
          'flex items-center gap-1',
          stickyActive && stickyLeadingClass({ surface: 'row', isSelected }),
        )}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
        }}
      >
        {selectable ? (
          rowSelectable ? (
            <Checkbox
              checked={isSelected}
              onCheckedChange={() => onToggle(rowKey)}
              aria-label={ui.common.selectRow}
            />
          ) : (
            <span aria-hidden className="inline-block w-4 shrink-0" />
          )
        ) : null}
        <RowMenu items={rowMenu?.(row) ?? []} />
      </span>
      {fields.map((field) => {
        const stickyLeft = stickyActive ? stickyLayout?.leftById[field.id] : undefined;
        const alignClass = cn(
          field.align === 'center' && 'justify-center',
          field.align === 'end' && 'justify-end',
        );
        if (stickyLeft !== undefined) {
          const isLastSticky = stickyLayout?.lastPinnedId === field.id;
          return (
            <span
              key={field.id}
              role="cell"
              data-cell-field={field.id}
              data-sticky-cell=""
              style={{ left: stickyLeft }}
              className={cn(
                'flex min-w-0 items-center',
                stickyPinnedColClass({
                  surface: 'row',
                  isSelected,
                  showDivider: isLastSticky && Boolean(stickyLayout?.showDivider),
                }),
              )}
            >
              <span
                className={cn(
                  'flex min-w-0 flex-1 items-center gap-2 overflow-hidden',
                  alignClass,
                  wrapText && TABLE_WRAP_CELL_CLASS,
                )}
              >
                {field.render(row)}
              </span>
            </span>
          );
        }
        return (
          <span
            key={field.id}
            role="cell"
            data-cell-field={field.id}
            className={cn(
              'flex min-w-0 items-center gap-2 overflow-hidden',
              alignClass,
              wrapText && TABLE_WRAP_CELL_CLASS,
            )}
          >
            {field.render(row)}
          </span>
        );
      })}
      {actions ? (
        <span
          role="cell"
          className="flex items-center"
          data-actions-cell=""
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
        >
          {actions(row)}
        </span>
      ) : null}
    </div>
  );
}

/** memo с сохранением дженерика: строка перерисовывается только когда
 *  меняются ЕЁ данные, режим отображения или её собственный флаг выбора. */
export const DataTableRow = memo(DataTableRowInner) as typeof DataTableRowInner;
