import { useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, FolderOpen, Loader2 } from 'lucide-react';
import type { FolderAvailableAction, NodeKind, ProjectNode } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import type { RowMenuItem } from '../../../../shared/views/row-menu.js';
import type { StructureNoNodeRow, StructureRow } from '../lib/structure-tree.js';
import {
  readRootFontSizePx,
  useStructureVirtualWindow,
  type VirtualWindowItem,
} from '../lib/use-structure-virtual-window.js';
import { nodeMenuItems, taskMenuItems, type StructureMenuActions } from './structure-menus.js';
import {
  MobileStructureActionSheet,
  MobileStructureNodeRow,
  MobileStructureTaskRow,
  type MobileMenuTarget,
} from './mobile-structure-rows.js';

/**
 * Мобильный просмотр вкладки «Структура» проекта (< 768px):
 * - чистый вертикальный список-дерево с виртуализацией на крупных проектах (#2053);
 * - без чекбоксов и нижнего островка массовых действий (не перекрывается FAB `+`);
 * - тап по папке открывает панель свойств, тап по задаче — карточку задачи;
 * - кнопка `⋯` и долгое нажатие открывают полноширинную шторку `AdaptiveSheet`.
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
  loadingMoreTasks = false,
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
  /** Идёт фоновая догрузка следующих страниц задач проекта (#2053). */
  loadingMoreTasks?: boolean;
  onToggleBranch: (id: string) => void;
  onToggleNoNode: () => void;
  onSelectNode: (id: string) => void;
  onOpenTask: (id: string) => void;
  onMoveTasks: (taskIds: string[]) => void;
  onRemoveFromStructure: (taskId: string) => void;
  onRunFolderAction: (node: ProjectNode, action: FolderAvailableAction) => void;
}) {
  const [menuTarget, setMenuTarget] = useState<MobileMenuTarget | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  type MobileEntry =
    | { key: string; kind: 'node'; row: Extract<StructureRow, { kind: 'node' }> }
    | {
        key: string;
        kind: 'task';
        row: Extract<StructureRow, { kind: 'task' }>;
        inStructure: boolean;
      }
    | { key: string; kind: 'noNode'; row: StructureNoNodeRow };

  const entries = useMemo<MobileEntry[]>(() => {
    const list: MobileEntry[] = [];
    for (const row of treeRows) {
      if (row.kind === 'node') list.push({ key: `node:${row.node.id}`, kind: 'node', row });
      else if (row.kind === 'task') {
        list.push({ key: `task:${row.task.id}`, kind: 'task', row, inStructure: true });
      }
    }
    if (noNodeRow) {
      list.push({ key: 'no-node', kind: 'noNode', row: noNodeRow });
      // `useStructureModel` уже очищает `noNodeTasks` при свёрнутой секции без поиска,
      // но оставляет совпадения при активном поиске (#2053).
      for (const row of noNodeTasks) {
        if (row.kind === 'task') {
          list.push({ key: `nonode:${row.task.id}`, kind: 'task', row, inStructure: false });
        }
      }
    }
    return list;
  }, [treeRows, noNodeRow, noNodeTasks]);

  const virtualItems = useMemo<VirtualWindowItem[]>(() => {
    const rem = readRootFontSizePx();
    return entries.map((entry) => ({
      key: entry.key,
      estimateHeight: entry.kind === 'noNode' ? 2.75 * rem : 3.5 * rem,
    }));
  }, [entries]);

  const { startIndex, endIndex, topSpacerPx, bottomSpacerPx } = useStructureVirtualWindow({
    scrollRef: listRef,
    items: virtualItems,
    enabled: true,
  });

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
        ref={listRef}
        role="list"
        aria-label={ui.projects.tabStructure}
        className="h-full overflow-x-hidden overflow-y-auto pb-24"
      >
        {topSpacerPx > 0 ? <div aria-hidden style={{ height: topSpacerPx }} /> : null}
        {entries.slice(startIndex, endIndex).map((entry) => {
          if (entry.kind === 'node') {
            const kind = kindById.get(entry.row.node.kindId);
            const hasFolderActions = (kind?.actions?.length ?? 0) > 0;
            return (
              <MobileStructureNodeRow
                key={entry.key}
                row={entry.row}
                kind={kind}
                isCollapsed={collapsed.has(entry.row.node.id)}
                onToggleBranch={() => onToggleBranch(entry.row.node.id)}
                onSelect={() => onSelectNode(entry.row.node.id)}
                onOpenMenu={() =>
                  setMenuTarget({ kind: 'node', node: entry.row.node, hasFolderActions })
                }
              />
            );
          }

          if (entry.kind === 'noNode') {
            return (
              <div key={entry.key} className="mt-2">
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
                  <FolderOpen className="size-4 shrink-0" strokeWidth={1.75} aria-hidden />
                  <span className="min-w-0 flex-1 truncate">{ui.structure.noNodeSection}</span>
                  {loadingMoreTasks ? (
                    <Loader2
                      className="size-4 shrink-0 animate-spin"
                      strokeWidth={1.75}
                      aria-hidden
                    />
                  ) : null}
                  <span className="shrink-0 font-mono tabular-nums">{entry.row.count}</span>
                </button>
              </div>
            );
          }

          return (
            <div key={entry.key} role="listitem">
              <MobileStructureTaskRow
                task={entry.row.task}
                depth={entry.row.depth}
                onOpen={() => onOpenTask(entry.row.task.id)}
                onOpenMenu={() =>
                  setMenuTarget({
                    kind: 'task',
                    task: entry.row.task,
                    inStructure: entry.inStructure,
                  })
                }
              />
            </div>
          );
        })}
        {bottomSpacerPx > 0 ? <div aria-hidden style={{ height: bottomSpacerPx }} /> : null}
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
