import { memo, type ReactNode } from 'react';
import { Trash2 } from 'lucide-react';
import type { TaskListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Checkbox } from '@nodus/ui/components/checkbox';
import { cn } from '@nodus/ui/lib/utils';

import { makeCardRowMenuItems } from '../views/card-row-menu.js';
import { RowMenu, type RowMenuItem } from '../views/row-menu.js';
import {
  STICKY_LEADING_STYLE,
  stickyLeadingClass,
  stickyPinnedColClass,
  type StickyColumnsLayout,
} from '../views/table-sticky.js';
import type { FieldDef, ViewField } from '../views/use-view-fields.js';
import type { TaskRow } from './task-tree.js';
import { graphX, TaskListTree } from './task-list-graph.js';

/** Контекст ячейки дерева задач: состояние ветки (счётчик свёрнутых потомков). */
export interface TaskTreeCellContext {
  branchCollapsed?: boolean;
  childCount?: number;
}

/** Колонка таблицы-дерева задач: общая для журнала «Задачи» и вкладки проекта (I6). */
export interface TaskTreeFieldDef extends FieldDef {
  render: (task: TaskListItem, ctx: TaskTreeCellContext) => ReactNode;
  /** Значение для клиентской сортировки сиблингов внутри веток. */
  sortValue?: (task: TaskListItem) => string | number | null;
}

/**
 * Строка дерева задач (A6-4, #632) — отдельная и мемоизированная: выбор
 * строки, ховер и подвод курсора к краю перерисовывали все строки журнала.
 * Пропсы — только данные строки и СТАБИЛЬНЫЕ ссылки (useCallback в списке):
 * свой флаг выбора, а не множество `selected` целиком.
 */

export interface TaskListRowProps {
  row: TaskRow;
  isSelected: boolean;
  /** Показывать чекбокс выбора в ведущей колонке (в списках без массовых действий — `false`). */
  selectable?: boolean;
  branchCollapsed: boolean;
  fields: readonly ViewField<TaskTreeFieldDef>[];
  gridTemplateColumns: string;
  /** Геометрия закреплённых слева колонок (#1836). */
  stickyLayout?: StickyColumnsLayout;
  /** Стабильные ссылки (useCallback выше): мемоизация строки без них мертва. */
  onOpen: (row: TaskRow, rowEl: HTMLElement) => void;
  onHover?: (taskId: string) => void;
  onToggleSelected?: (taskId: string) => void;
  onToggleBranch: (taskId: string) => void;
  rowMenu: (row: TaskRow) => RowMenuItem[];
}

export const TaskListRow = memo(function TaskListRow({
  row,
  isSelected,
  selectable = true,
  branchCollapsed,
  fields,
  gridTemplateColumns,
  stickyLayout,
  onOpen,
  onHover,
  onToggleSelected,
  onToggleBranch,
  rowMenu,
}: TaskListRowProps) {
  const { task } = row;
  const stickyActive = stickyLayout?.active ?? false;
  return (
    <div
      role="row"
      tabIndex={0}
      onClick={(e) => onOpen(row, e.currentTarget)}
      onPointerEnter={onHover ? () => onHover(task.id) : undefined}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen(row, e.currentTarget);
        }
      }}
      className={cn(
        'group/row grid h-12 w-full cursor-pointer items-stretch gap-3 border-b border-border/60 px-4 transition-colors [content-visibility:auto] [contain-intrinsic-size:auto_3rem] last:border-b-0 hover:bg-accent/40 focus-visible:outline-2 focus-visible:outline-ring',
        isSelected && 'bg-accent/50',
      )}
      style={{ gridTemplateColumns }}
    >
      {/* Ведущая ячейка (выбор + «шашка»): клики не всплывают
        до строки — ветку/карточку не открывает. */}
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
          // Esc должен всплывать до карточки: гасим только активацию строки.
          if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
        }}
      >
        {selectable && onToggleSelected ? (
          <Checkbox
            checked={isSelected}
            onCheckedChange={() => onToggleSelected(task.id)}
            aria-label={ui.common.selectRow}
          />
        ) : null}
        <RowMenu items={rowMenu(row)} />
      </span>
      <div
        role="cell"
        data-sticky-cell={stickyActive && stickyLayout?.extraLeadingLeft !== null ? '' : undefined}
        style={
          stickyActive && stickyLayout?.extraLeadingLeft !== null
            ? { left: stickyLayout?.extraLeadingLeft }
            : undefined
        }
        className={cn(
          'relative',
          stickyActive &&
            stickyLayout?.extraLeadingLeft !== null &&
            stickyPinnedColClass({ surface: 'row', isSelected }),
        )}
      >
        {row.hasChildren ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleBranch(task.id);
            }}
            aria-expanded={!branchCollapsed}
            aria-label={branchCollapsed ? ui.tasks.expandBranch : ui.tasks.collapseBranch}
            className="absolute top-1/2 -translate-y-1/2 cursor-pointer text-port/70 transition-colors duration-200 group-hover/row:text-port hover:text-port"
            style={{ left: graphX(row.depth) - 9 }}
          >
            <svg width={18} height={18} viewBox="0 0 18 18" aria-hidden>
              <circle
                cx={9}
                cy={9}
                r={7}
                fill="var(--card)"
                stroke="currentColor"
                strokeWidth={1}
              />
              <path
                d={branchCollapsed ? 'M6,9 L12,9 M9,6 L9,12' : 'M6,9 L12,9'}
                stroke="currentColor"
                strokeWidth={1.25}
              />
            </svg>
          </button>
        ) : null}
      </div>
      {fields.map((field) => {
        const stickyLeft = stickyActive ? stickyLayout?.leftById[field.id] : undefined;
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
              <span className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
                {field.render(task, { branchCollapsed, childCount: row.childCount })}
              </span>
            </span>
          );
        }
        return (
          <span
            key={field.id}
            role="cell"
            data-cell-field={field.id}
            className="flex min-w-0 items-center gap-2 overflow-hidden"
          >
            {field.render(task, { branchCollapsed, childCount: row.childCount })}
          </span>
        );
      })}
    </div>
  );
});

/** Пункты контекстного меню строки задачи («шашка»): карточка + ссылка + «Удалить», если разрешено. */
export function buildTaskRowMenu({
  row,
  canDelete,
  onOpenCard,
  onDelete,
}: {
  row: TaskRow;
  canDelete: boolean;
  onOpenCard: (ref: { kind: 'task'; id: string }) => void;
  onDelete: (taskId: string) => void;
}): RowMenuItem[] {
  const base = makeCardRowMenuItems({ kind: 'task', id: row.task.id }, onOpenCard);
  if (!canDelete) return base;
  return [
    ...base,
    {
      id: 'delete',
      icon: <Trash2 className="size-3.5" />,
      label: ui.tasks.deleteTask,
      danger: true,
      separatorBefore: true,
      onSelect: () => onDelete(row.task.id),
    },
  ];
}

/**
 * Обёртка строк дерева задач с SVG-графом вложенности (#1836): при активном
 * закреплении колонок граф прилипает слева вместе с ведущей и граф-колонкой,
 * не отрываясь от веток задач при горизонтальном скролле.
 */
export function TaskTreeRowsHost({
  rows,
  treeWidth,
  reveal,
  stickyActive,
  children,
}: {
  rows: TaskRow[];
  treeWidth: number;
  reveal: { taskId: string | null; key: number } | null;
  stickyActive: boolean;
  children: ReactNode;
}) {
  return (
    <div className="relative">
      {stickyActive ? (
        <div className="pointer-events-none sticky left-0 z-[4] h-0 overflow-visible">
          <TaskListTree rows={rows} width={treeWidth} reveal={reveal} />
        </div>
      ) : null}
      {children}
      {!stickyActive ? <TaskListTree rows={rows} width={treeWidth} reveal={reveal} /> : null}
    </div>
  );
}
