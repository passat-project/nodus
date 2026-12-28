import { useDraggable, useDroppable } from '@dnd-kit/core';
import { ChevronDown, ChevronRight, GitBranch, Link2, Plus, Unlink } from 'lucide-react';
import { taskHierarchyStrings, ui, type TaskBranchNode } from '@nodus/contracts';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@nodus/ui/components/context-menu';
import { cn } from '@nodus/ui/lib/utils';

import { stageTone } from '../../../shared/ui/board/stage-tone.js';

/** Идентификатор нижней drop-зоны для выноса подзадачи в самостоятельные (#1965). */
export const STANDALONE_DROP_ID = '__branch_standalone__';

/** Контекстные команды для узла дерева в левой панели «Подзадачи» (#1965). */
export interface BranchNodeActions {
  onAddSubtask: (node: TaskBranchNode) => void;
  onAttachSubtask: (node: TaskBranchNode) => void;
  onChangeParent: (node: TaskBranchNode, parentId: string | null) => void;
  onMakeStandalone: (node: TaskBranchNode, parentId: string) => void;
}

/**
 * Одна строка дерева в левой панели «Подзадачи» (#1965):
 * поддерживает клик-навигацию, сворачивание, быстрое «+» при наведении,
 * ПКМ-меню и перетаскивание (`@dnd-kit/core`) на десктопе.
 */
export function TaskBranchNodeRow({
  node,
  parentId,
  parentClosed,
  depth,
  isCurrent,
  pending,
  mobileRow,
  hasChildren,
  isCollapsed,
  dndEnabled,
  isDragOver,
  isDropInvalid,
  onToggle,
  onOpen,
  actions,
}: {
  node: TaskBranchNode;
  parentId: string | null;
  parentClosed: boolean;
  depth: number;
  isCurrent: boolean;
  pending: boolean;
  mobileRow: boolean;
  hasChildren: boolean;
  isCollapsed: boolean;
  dndEnabled: boolean;
  isDragOver: boolean;
  isDropInvalid: boolean;
  onToggle: () => void;
  onOpen: () => void;
  actions: BranchNodeActions;
}) {
  const isClosed = node.systemState === 'closed';
  const canDrag = dndEnabled && !node.hidden && !pending && !isClosed && !parentClosed;
  const canDrop = dndEnabled && !node.hidden && !pending && !isClosed;

  const {
    attributes,
    listeners,
    setNodeRef: setDragRef,
    isDragging,
  } = useDraggable({
    id: node.id,
    disabled: !canDrag,
    data: { node, parentId },
    // Задаём `role: 'treeitem'` и `tabIndex: -1`, чтобы не создавать вложенный `role="button"`
    // вокруг внутренних кнопок строки (шеврон, переход, «+»).
    attributes: { role: 'treeitem', tabIndex: -1 },
  });
  const { setNodeRef: setDropRef } = useDroppable({
    id: node.id,
    disabled: !canDrop,
  });

  const setRef = (el: HTMLDivElement | null) => {
    setDragRef(el);
    setDropRef(el);
  };

  const h = taskHierarchyStrings;
  const canCreateOrAttach = !node.hidden && !pending && !isClosed;
  const canReparentNode = !node.hidden && !pending && !isClosed && !parentClosed;
  const canMakeStandalone = canReparentNode && parentId !== null;
  const hasAnyMenuAction = canCreateOrAttach || canReparentNode;

  const rowBody = (
    <div
      ref={setRef}
      {...(canDrag ? attributes : {})}
      {...(canDrag ? listeners : {})}
      className={cn(
        'group flex items-center gap-1 transition-colors',
        mobileRow ? 'min-h-12 rounded-xl px-2 py-1.5' : 'rounded-md py-1 pr-1 pl-1.5',
        isCurrent
          ? 'bg-accent font-medium text-foreground'
          : 'text-secondary-foreground hover:bg-accent/50 active:bg-accent',
        isDragging && 'opacity-40',
        isDragOver && !isDropInvalid && 'bg-primary/15 ring-1 ring-primary/50',
        isDragOver && isDropInvalid && 'opacity-50',
      )}
      style={{ marginLeft: depth * 14 }}
    >
      {hasChildren ? (
        <button
          type="button"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={onToggle}
          aria-label={isCollapsed ? ui.tasks.expandBranch : ui.tasks.collapseBranch}
          className={cn(
            'shrink-0 text-muted-foreground hover:text-foreground',
            mobileRow && 'grid size-8 place-items-center rounded-lg active:bg-accent',
          )}
        >
          {isCollapsed ? (
            <ChevronRight className="size-[0.8rem]" strokeWidth={1.75} />
          ) : (
            <ChevronDown className="size-[0.8rem]" strokeWidth={1.75} />
          )}
        </button>
      ) : (
        <span className={cn('shrink-0', mobileRow ? 'size-4' : 'size-[0.8rem]')} />
      )}
      {node.hidden ? (
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span
            aria-hidden
            className={cn(
              'size-1.5 shrink-0 rounded-full',
              stageTone[node.stageColor ?? 'neutral'].dot,
            )}
            title={node.stageName ?? undefined}
          />
          <span
            className="min-w-0 flex-1 truncate text-left text-sm text-muted-foreground"
            title={ui.tasks.branchHiddenNode}
          >
            {node.title}
          </span>
          <span className="shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
            {node.number}
          </span>
        </div>
      ) : (
        <button
          type="button"
          disabled={pending}
          onClick={onOpen}
          className={cn(
            'flex min-w-0 flex-1 items-center gap-2 text-left text-sm',
            mobileRow && 'min-h-10',
            pending && 'cursor-default opacity-70',
          )}
          title={node.title}
        >
          <span
            aria-hidden
            className={cn(
              'size-1.5 shrink-0 rounded-full',
              stageTone[node.stageColor ?? 'neutral'].dot,
            )}
            title={node.stageName ?? undefined}
          />
          <span className="min-w-0 flex-1 truncate">{node.title}</span>
          <span className="shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
            {pending ? '…' : node.number}
          </span>
        </button>
      )}
      {canCreateOrAttach ? (
        <button
          type="button"
          aria-label={h.branchMenuAddSubtask}
          title={h.branchMenuAddSubtask}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            actions.onAddSubtask(node);
          }}
          className={cn(
            'shrink-0 text-muted-foreground transition-opacity hover:bg-accent hover:text-foreground',
            mobileRow
              ? 'grid size-10 place-items-center rounded-xl active:bg-accent'
              : 'rounded p-0.5 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 max-md:opacity-100',
          )}
        >
          <Plus className={mobileRow ? 'size-4' : 'size-[0.8rem]'} strokeWidth={1.75} />
        </button>
      ) : (
        <span aria-hidden className={cn('shrink-0', mobileRow ? 'size-10' : 'p-0.5')}>
          {!mobileRow ? <span className="block size-[0.8rem]" /> : null}
        </span>
      )}
    </div>
  );

  if (!hasAnyMenuAction || mobileRow) return rowBody;

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{rowBody}</ContextMenuTrigger>
      <ContextMenuContent className="w-auto min-w-48">
        {canCreateOrAttach ? (
          <>
            <ContextMenuItem onSelect={() => actions.onAddSubtask(node)}>
              <Plus className="size-[0.8rem]" strokeWidth={1.75} />
              {h.branchMenuAddSubtask}
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => actions.onAttachSubtask(node)}>
              <Link2 className="size-[0.8rem]" strokeWidth={1.75} />
              {h.branchMenuAttachSubtask}
            </ContextMenuItem>
          </>
        ) : null}
        {canCreateOrAttach && canReparentNode ? <ContextMenuSeparator /> : null}
        {canReparentNode ? (
          <ContextMenuItem onSelect={() => actions.onChangeParent(node, parentId)}>
            <GitBranch className="size-[0.8rem]" strokeWidth={1.75} />
            {h.branchMenuChangeParent}
          </ContextMenuItem>
        ) : null}
        {canMakeStandalone && parentId ? (
          <ContextMenuItem onSelect={() => actions.onMakeStandalone(node, parentId)}>
            <Unlink className="size-[0.8rem]" strokeWidth={1.75} />
            {h.branchMenuMakeStandalone}
          </ContextMenuItem>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
}

/**
 * Drop-зона «Сделать самостоятельной» во время перетаскивания подзадачи (#1965):
 * позиционируется поверх нижнего края панели (`absolute`), чтобы при старте DnD
 * ни одна строка дерева не сдвигалась (`Δy = 0px`).
 */
export function BranchStandaloneDropZone({ active }: { active: boolean }) {
  const { setNodeRef, isOver } = useDroppable({ id: STANDALONE_DROP_ID, disabled: !active });
  if (!active) return null;
  return (
    <div
      ref={setNodeRef}
      className={cn(
        'absolute inset-x-2 bottom-2 z-20 flex items-center justify-center gap-1.5 rounded-lg border border-dashed px-2.5 py-2.5 text-xs shadow-sm transition-colors',
        isOver
          ? 'border-primary bg-primary/15 font-medium text-primary'
          : 'border-border bg-card/95 text-muted-foreground backdrop-blur-xs',
      )}
    >
      <Unlink className="size-[0.8rem] shrink-0" strokeWidth={1.75} aria-hidden />
      <span>{taskHierarchyStrings.branchDropStandalone}</span>
    </div>
  );
}
