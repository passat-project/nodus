import { ChevronDown, ChevronRight, GripVertical } from 'lucide-react';
import type { FolderTreeNode, NodeKind } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { NodeKindTile } from '../../../../shared/ui/node-kind-icon.js';
import { AddChildPopover } from './folder-tree-dialogs.js';

export { FolderTreeHeader, FolderTreePalette } from './folder-tree-palette.js';

const t = ui.projectScheme.tree;
export const MIME_KIND = 'application/x-nodus-kind';
export const MIME_NODE = 'application/x-nodus-tree-node';

/** Тип перетаскиваемого элемента конструктора дерева папок. */
export type FolderTreeDragItem =
  { kind: 'palette'; kindId: string } | { kind: 'node'; nodeId: string } | null;

/** Позиция сброса перетаскивания (в корень или относительно конкретной строки). */
export type FolderTreeDropHint =
  | { kind: 'root' }
  | { kind: 'node'; nodeId: string; placement: 'before' | 'inside' | 'after' }
  | null;

/** Вычисляет зону сброса `before` / `inside` / `after` по положению курсора над строкой дерева. */
export function treeDropPlacement(
  e: React.DragEvent,
  el: HTMLElement,
): 'before' | 'inside' | 'after' {
  const r = el.getBoundingClientRect();
  const p = (e.clientY - r.top) / Math.max(r.height, 1);
  return p < 0.25 ? 'before' : p > 0.75 ? 'after' : 'inside';
}

/** Одна строка дерева-проводника папок со сворачиванием ветки и зонами сброса `before/inside/after`. */
export function FolderTreeRow({
  node,
  depth,
  kind,
  activeKinds,
  canSetup,
  isSelected,
  hasChildren,
  isCollapsed,
  rowDrop,
  onSelect,
  onToggleCollapse,
  onAddChild,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
}: {
  node: FolderTreeNode;
  depth: number;
  kind: NodeKind | null;
  activeKinds: readonly NodeKind[];
  canSetup: boolean;
  isSelected: boolean;
  hasChildren: boolean;
  isCollapsed: boolean;
  rowDrop: 'before' | 'inside' | 'after' | null;
  onSelect: () => void;
  onToggleCollapse: () => void;
  onAddChild: (kindId: string) => void;
  onDragStart: (e: React.DragEvent) => void;
  onDragEnd: () => void;
  onDragOver: (e: React.DragEvent) => void;
  onDrop: (e: React.DragEvent) => void;
}) {
  return (
    <div
      draggable={canSetup}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragOver={onDragOver}
      onDrop={onDrop}
      style={{ paddingLeft: `${depth * 20}px` }}
      className="relative py-0.5"
    >
      {rowDrop === 'before' ? (
        <div className="pointer-events-none absolute inset-x-0 top-0 h-0.5 rounded-full bg-primary" />
      ) : null}
      <div
        onClick={onSelect}
        className={cn(
          'flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-sm transition-colors',
          isSelected
            ? 'border-primary/60 bg-accent/60'
            : 'border-border/70 bg-card hover:bg-accent/35',
          rowDrop === 'inside' && 'border-primary bg-primary/8 ring-1 ring-primary/40',
        )}
      >
        {hasChildren ? (
          <button
            type="button"
            aria-label={isCollapsed ? t.expandBranch : t.collapseBranch}
            onClick={(e) => {
              e.stopPropagation();
              onToggleCollapse();
            }}
            className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            {isCollapsed ? (
              <ChevronRight className="size-3.5" strokeWidth={1.75} />
            ) : (
              <ChevronDown className="size-3.5" strokeWidth={1.75} />
            )}
          </button>
        ) : (
          <span className="inline-block size-5 shrink-0" aria-hidden />
        )}
        {canSetup ? (
          <GripVertical
            className="size-3.5 shrink-0 cursor-grab text-muted-foreground/50"
            strokeWidth={1.75}
          />
        ) : null}
        {kind ? (
          <NodeKindTile
            icon={kind.icon}
            color={kind.color}
            className="size-6 shrink-0 rounded-md"
          />
        ) : null}
        <div className="flex min-w-0 flex-1 flex-col">
          <span
            className="truncate text-sm font-medium leading-tight text-foreground"
            title={node.name}
          >
            {node.name}
          </span>
          <span className="text-[11px] leading-tight text-muted-foreground">
            {t.modes[node.mode]}
          </span>
        </div>
        {canSetup ? <AddChildPopover kinds={activeKinds} onPick={onAddChild} /> : null}
      </div>
      {rowDrop === 'after' ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-primary" />
      ) : null}
    </div>
  );
}
