import { useState } from 'react';
import { ChevronDown, ChevronRight, FolderOpen, MoreHorizontal } from 'lucide-react';
import type { FolderAvailableAction, NodeKind, ProjectNode } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { useLongPress } from '../../../../shared/lib/use-long-press.js';
import { NodeKindTile } from '../../../../shared/ui/node-kind-icon.js';
import type { RowMenuItem } from '../../../../shared/views/row-menu.js';
import type { StructureNoNodeRow, StructureRow } from '../lib/structure-tree.js';
import { nodeMenuItems, taskMenuItems, type StructureMenuActions } from './structure-menus.js';
import {
  isNotRowControl,
  MAX_MOBILE_DEPTH,
  MOBILE_INDENT_PX,
  MobileStructureActionSheet,
  MobileStructureTaskRow,
  type MobileMenuTarget,
} from './mobile-structure-rows.js';

/** Строка папки в мобильном дереве структуры: тап — свойства, удержание/`⋯` — шторка действий. */
function MobileStructureNodeRow({
  row,
  kind,
  isCollapsed,
  onToggleBranch,
  onSelect,
  onOpenMenu,
}: {
  row: Extract<StructureRow, { kind: 'node' }>;
  kind: NodeKind | undefined;
  isCollapsed: boolean;
  onToggleBranch: () => void;
  onSelect: () => void;
  onOpenMenu: () => void;
}) {
  const indent = Math.min(row.depth, MAX_MOBILE_DEPTH) * MOBILE_INDENT_PX;
  const metaParts: string[] = [];
  if (kind?.name) metaParts.push(kind.name);
  if (row.subtree.taskCount > 0) {
    metaParts.push(`${row.subtree.doneCount}/${row.subtree.taskCount}`);
  }
  const longPress = useLongPress(() => onOpenMenu(), { canStart: isNotRowControl });

  return (
    <div
      role="listitem"
      data-mobile-structure-node={row.node.id}
      {...longPress}
      onContextMenu={(event) => {
        event.preventDefault();
        onOpenMenu();
      }}
      style={{ paddingLeft: `${8 + indent}px` }}
      className="flex min-h-14 select-none items-center gap-1.5 border-b border-border/60 py-2 pr-2 transition-colors active:bg-accent/50"
    >
      {row.hasChildren ? (
        <button
          type="button"
          data-mobile-row-control=""
          aria-label={isCollapsed ? ui.tasks.expandBranch : ui.tasks.collapseBranch}
          aria-expanded={!isCollapsed}
          onClick={(event) => {
            event.stopPropagation();
            onToggleBranch();
          }}
          className="flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground active:bg-accent active:text-foreground"
        >
          {isCollapsed ? (
            <ChevronRight className="size-4" strokeWidth={1.75} />
          ) : (
            <ChevronDown className="size-4" strokeWidth={1.75} />
          )}
        </button>
      ) : (
        <span className="w-3 shrink-0" aria-hidden />
      )}

      <button
        type="button"
        onClick={onSelect}
        className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
      >
        <NodeKindTile
          icon={kind?.icon ?? 'folder'}
          color={kind?.color ?? 'blue'}
          className="size-8"
        />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-sm font-medium text-foreground">{row.node.name}</span>
            {isCollapsed && row.descendantCount > 0 ? (
              <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
                +{row.descendantCount}
              </span>
            ) : null}
          </span>
          {metaParts.length > 0 ? (
            <span className="truncate text-xs text-muted-foreground">{metaParts.join(' · ')}</span>
          ) : null}
        </span>
      </button>

      <button
        type="button"
        data-mobile-row-control=""
        aria-label={ui.common.rowMenu}
        onClick={(event) => {
          event.stopPropagation();
          onOpenMenu();
        }}
        className="flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground active:bg-accent active:text-foreground"
      >
        <MoreHorizontal className="size-4" strokeWidth={1.75} />
      </button>
    </div>
  );
}

/**
 * Мобильный просмотр вкладки «Структура» проекта (< 768px):
 * - чистый вертикальный список-дерево без табличных колонок и горизонтального
 *   скролла (не мешает свайпам вкладок карточки);
 * - без чекбоксов и нижнего островка массовых действий (не перекрывается FAB `+`);
 * - тап по папке открывает панель свойств, тап по задаче — карточку задачи;
 * - кнопка `⋯` и долгое нажатие открывают полноширинную шторку `AdaptiveSheet`
 *   с крупными пальцевыми кнопками.
 */
export function MobileStructureList({
  projectId,
  treeRows,
  noNodeRow,
  noNodeTasks,
  kindById,
  collapsed,
  noNodeCollapsed,
  canEdit,
  actions,
  onToggleBranch,
  onToggleNoNode,
  onSelectNode,
  onOpenTask,
  onMoveTasks,
  onRemoveFromStructure,
  onRunFolderAction,
}: {
  projectId: string;
  treeRows: readonly StructureRow[];
  noNodeRow: StructureNoNodeRow | null;
  noNodeTasks: readonly StructureRow[];
  kindById: ReadonlyMap<string, NodeKind>;
  collapsed: ReadonlySet<string>;
  noNodeCollapsed: boolean;
  canEdit: boolean;
  actions: StructureMenuActions;
  onToggleBranch: (id: string) => void;
  onToggleNoNode: () => void;
  onSelectNode: (id: string) => void;
  onOpenTask: (id: string) => void;
  onMoveTasks: (taskIds: string[]) => void;
  onRemoveFromStructure: (taskId: string) => void;
  onRunFolderAction: (node: ProjectNode, action: FolderAvailableAction) => void;
}) {
  const [menuTarget, setMenuTarget] = useState<MobileMenuTarget | null>(null);

  const sheetTitle =
    menuTarget?.kind === 'node'
      ? menuTarget.node.name
      : menuTarget?.kind === 'task'
        ? menuTarget.task.title
        : '';

  const sheetItems: RowMenuItem[] =
    menuTarget?.kind === 'node'
      ? nodeMenuItems(menuTarget.node, actions, canEdit)
      : menuTarget?.kind === 'task'
        ? taskMenuItems(menuTarget.task.id, {
            open: onOpenTask,
            moveTasks: onMoveTasks,
            removeFromStructure: onRemoveFromStructure,
            inStructure: menuTarget.inStructure,
            canMove: canEdit,
          })
        : [];

  return (
    <>
      <div
        role="list"
        aria-label={ui.projects.tabStructure}
        className="h-full overflow-x-hidden overflow-y-auto pb-24"
      >
        {treeRows.map((row) => {
          if (row.kind === 'node') {
            const kind = kindById.get(row.node.kindId);
            const hasFolderActions = (kind?.actions?.length ?? 0) > 0;
            return (
              <MobileStructureNodeRow
                key={`node:${row.node.id}`}
                row={row}
                kind={kind}
                isCollapsed={collapsed.has(row.node.id)}
                onToggleBranch={() => onToggleBranch(row.node.id)}
                onSelect={() => onSelectNode(row.node.id)}
                onOpenMenu={() => setMenuTarget({ kind: 'node', node: row.node, hasFolderActions })}
              />
            );
          }

          if (row.kind === 'task') {
            return (
              <div key={`task:${row.task.id}`} role="listitem">
                <MobileStructureTaskRow
                  task={row.task}
                  depth={row.depth}
                  onOpen={() => onOpenTask(row.task.id)}
                  onOpenMenu={() =>
                    setMenuTarget({ kind: 'task', task: row.task, inStructure: true })
                  }
                />
              </div>
            );
          }

          return null;
        })}

        {noNodeRow ? (
          <div className="mt-2">
            <button
              type="button"
              onClick={onToggleNoNode}
              aria-expanded={!noNodeCollapsed}
              className="flex min-h-11 w-full items-center gap-2 border-y border-border/60 bg-muted/35 px-3 text-left text-xs font-medium text-muted-foreground active:bg-accent/50"
            >
              {noNodeCollapsed ? (
                <ChevronRight className="size-4 shrink-0" strokeWidth={1.75} />
              ) : (
                <ChevronDown className="size-4 shrink-0" strokeWidth={1.75} />
              )}
              <FolderOpen className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
              <span className="min-w-0 flex-1 truncate">{ui.structure.noNodeSection}</span>
              <span className="shrink-0 font-mono tabular-nums">{noNodeRow.count}</span>
            </button>
            {!noNodeCollapsed
              ? noNodeTasks.map((row) =>
                  row.kind === 'task' ? (
                    <MobileStructureTaskRow
                      key={`nonode:${row.task.id}`}
                      task={row.task}
                      depth={row.depth}
                      onOpen={() => onOpenTask(row.task.id)}
                      onOpenMenu={() =>
                        setMenuTarget({ kind: 'task', task: row.task, inStructure: false })
                      }
                    />
                  ) : null,
                )
              : null}
          </div>
        ) : null}
      </div>

      <MobileStructureActionSheet
        projectId={projectId}
        target={menuTarget}
        title={sheetTitle}
        items={sheetItems}
        onRunFolderAction={onRunFolderAction}
        onClose={() => setMenuTarget(null)}
      />
    </>
  );
}
