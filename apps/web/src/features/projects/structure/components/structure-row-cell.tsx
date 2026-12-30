import type { CSSProperties, ReactNode } from 'react';
import { ChevronRight, Loader2 } from 'lucide-react';
import { useDroppable } from '@dnd-kit/core';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import {
  TABLE_WRAP_CELL_CLASS,
  stickyPinnedColClass,
} from '../../../../shared/views/table-sticky.js';
import { NO_NODE_DROP_ID } from '../lib/use-structure-dnd.js';

/**
 * Ячейка строки дерева структуры (#1836): единая обёртка для обычной и
 * закреплённой (`sticky`) колонки с точным `stickyLeft`, поддержкой переноса
 * текста (`wrapText`) и отступа вложенности (`indentPx`). Вынесена из
 * `structure-rows.tsx` для соблюдения I5 (≤ 300 строк).
 */
export function StructureRowCell({
  fieldId,
  stickyLeft,
  showDivider,
  surface,
  selected,
  wrapText,
  indentPx,
  children,
}: {
  fieldId: string;
  stickyLeft?: number;
  showDivider: boolean;
  surface: 'row' | 'muted-row';
  selected: boolean;
  wrapText: boolean;
  indentPx?: number;
  children: ReactNode;
}) {
  const indentStyle: CSSProperties | undefined =
    indentPx !== undefined ? { paddingLeft: indentPx } : undefined;

  if (stickyLeft !== undefined) {
    return (
      <span
        role="cell"
        data-cell-field={fieldId}
        data-sticky-cell=""
        style={{ left: stickyLeft, ...indentStyle }}
        className={cn(
          'flex min-w-0 items-center',
          stickyPinnedColClass({ surface, isSelected: selected, showDivider }),
        )}
      >
        <span
          className={cn(
            'flex min-w-0 flex-1 items-center gap-2 overflow-hidden',
            wrapText && TABLE_WRAP_CELL_CLASS,
          )}
        >
          {children}
        </span>
      </span>
    );
  }

  return (
    <span
      role="cell"
      data-cell-field={fieldId}
      className={cn(
        'flex min-w-0 items-center gap-2 overflow-hidden',
        wrapText && TABLE_WRAP_CELL_CLASS,
      )}
      style={indentStyle}
    >
      {children}
    </span>
  );
}

/** Секция «Без узла» внизу дерева: заголовок + droppable-полоса для задач. */
export function StructureNoNodeRowView({
  count,
  dropActive,
  collapsed,
  loadingMore = false,
  onToggle,
}: {
  count: number;
  dropActive: boolean;
  collapsed: boolean;
  /** Идёт фоновая догрузка следующих страниц задач проекта (#2053). */
  loadingMore?: boolean;
  onToggle: () => void;
}) {
  const drop = useDroppable({ id: NO_NODE_DROP_ID });
  return (
    <div
      ref={drop.setNodeRef}
      className={cn(
        'flex h-10 w-full items-center gap-2 border-b border-border/60 bg-muted/40 px-4 text-muted-foreground transition-colors',
        dropActive && 'bg-accent/60 ring-1 ring-ring/40 ring-inset',
      )}
    >
      <div className="sticky left-4 flex min-w-0 items-center gap-2">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={!collapsed}
          aria-label={collapsed ? ui.tasks.expandBranch : ui.tasks.collapseBranch}
          className="flex size-5 shrink-0 items-center justify-center text-muted-foreground transition-colors hover:text-foreground"
        >
          <ChevronRight
            className={cn('size-3.5 transition-transform', !collapsed && 'rotate-90')}
            strokeWidth={1.75}
          />
        </button>
        <span className="text-sm font-medium text-foreground">{ui.structure.noNodeSection}</span>
        <span className="font-mono text-label-sm tabular-nums">{count}</span>
        {loadingMore ? (
          <Loader2
            aria-hidden
            className="size-4 shrink-0 animate-spin text-muted-foreground"
            strokeWidth={1.75}
          />
        ) : null}
        <span className="truncate text-label-sm">{ui.structure.noNodeHint}</span>
      </div>
    </div>
  );
}
