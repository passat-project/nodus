import {
  ChevronDown,
  ChevronRight,
  FolderTree,
  GripVertical,
  Plus,
  Save,
  Trash2,
} from 'lucide-react';
import type { FolderTreeNode, NodeKind } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { NodeChip } from '@nodus/ui/components/node-chip';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';

import { NodeKindTile } from '../../../../shared/ui/node-kind-icon.js';
import { AddChildPopover } from './folder-tree-dialogs.js';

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

/** Верхняя полоса действий конструктора дерева папок («Очистить» / «Сохранить»). */
export function FolderTreeHeader({
  hasNodes,
  canSetup,
  dirty,
  hasProblems,
  saving,
  onClear,
  onSave,
}: {
  hasNodes: boolean;
  canSetup: boolean;
  dirty: boolean;
  hasProblems: boolean;
  saving: boolean;
  onClear: () => void;
  onSave: () => void;
}) {
  return (
    <div className="flex h-12 shrink-0 items-center justify-between gap-2 px-6">
      <div className="flex min-w-0 items-center gap-2">
        <FolderTree className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
        <span className="whitespace-nowrap text-sm font-medium text-foreground">{t.treeTitle}</span>
        {hasNodes ? (
          <NodeChip tone="info" className="shrink-0 whitespace-nowrap">
            {t.lawActiveBadge}
          </NodeChip>
        ) : null}
      </div>
      {canSetup ? (
        <div className="flex shrink-0 items-center gap-2">
          {hasNodes ? (
            <Button type="button" variant="ghost" size="sm" onClick={onClear} disabled={saving}>
              <Trash2 data-icon="inline-start" className="size-4" strokeWidth={1.75} />
              {t.clearTree}
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            disabled={!dirty || hasProblems || saving}
            onClick={onSave}
          >
            <Save data-icon="inline-start" className="size-4" strokeWidth={1.75} />
            {t.saveTree}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** Левая библиотека видов папок портала (`w-60`, спокойный тон `bg-muted/20`). */
export function FolderTreePalette({
  activeKinds,
  selectedNodeId,
  onStartDrag,
  onEndDrag,
  onAddKind,
}: {
  activeKinds: readonly NodeKind[];
  selectedNodeId: string | null;
  onStartDrag: (kindId: string) => void;
  onEndDrag: () => void;
  onAddKind: (kindId: string, parentId: string | null) => void;
}) {
  return (
    <aside className="flex w-60 shrink-0 flex-col gap-3 overflow-y-auto border-r border-border bg-muted/20 p-4">
      <NodeLabel label={t.paletteTitle} />
      <div className="flex flex-col gap-1">
        {activeKinds.map((kind) => (
          <div
            key={kind.id}
            draggable
            onDragStart={(e) => {
              onStartDrag(kind.id);
              e.dataTransfer.setData(MIME_KIND, kind.id);
              e.dataTransfer.effectAllowed = 'copyMove';
            }}
            onDragEnd={onEndDrag}
            className="group flex cursor-grab items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-foreground transition-colors hover:bg-accent/60 active:cursor-grabbing"
          >
            <NodeKindTile
              icon={kind.icon}
              color={kind.color}
              className="size-6 shrink-0 rounded-md"
            />
            <span className="min-w-0 flex-1 truncate" title={kind.name}>
              {kind.name}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              title={selectedNodeId ? t.addChild : t.addToRoot}
              aria-label={selectedNodeId ? t.addChild : t.addToRoot}
              className="shrink-0 opacity-60 group-hover:opacity-100"
              onClick={() => onAddKind(kind.id, selectedNodeId)}
            >
              <Plus className="size-3.5" strokeWidth={1.75} />
            </Button>
          </div>
        ))}
      </div>
    </aside>
  );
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
          'flex items-center gap-1.5 rounded-lg border px-2 py-1.5 text-sm transition-colors',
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
