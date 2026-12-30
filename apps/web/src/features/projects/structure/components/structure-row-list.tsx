import { useMemo, type RefObject } from 'react';
import type {
  CustomFieldRef,
  FolderAvailableAction,
  NodeKind,
  ProjectNode,
  ProjectNodeSummaryItem,
} from '@nodus/contracts';
import type { RowSelection } from '../../../../shared/views/use-row-selection.js';
import type { StickyColumnsLayout } from '../../../../shared/views/table-sticky.js';
import type { StructureAttributeDefs, StructureField } from './structure-cells.js';
import {
  StructureNoNodeRowView,
  StructureNodeRowView,
  StructureTaskRowView,
} from './structure-rows.js';
import { nodeMenuItems, taskMenuItems, type StructureMenuActions } from './structure-menus.js';
import type { StructureNoNodeRow, StructureRow, StructureTaskRow } from '../lib/structure-tree.js';
import type { StructureDnd } from '../lib/use-structure-dnd.js';
import {
  readRootFontSizePx,
  useStructureVirtualWindow,
  type VirtualWindowItem,
} from '../lib/use-structure-virtual-window.js';

/** Единый элемент плоского списка строк дерева для виртуализации (#2053). */
type FlatStructureEntry =
  | { key: string; kind: 'node'; row: Extract<StructureRow, { kind: 'node' }> }
  | { key: string; kind: 'task'; row: StructureTaskRow; inStructure: boolean }
  | { key: string; kind: 'noNode'; row: StructureNoNodeRow };

/**
 * Рендер строк дерева структуры: узлы, задачи-листья и секция «Без узла».
 * При больших проектах (> 80 строк) список виртуализируется на спейсерах
 * (`useStructureVirtualWindow`, #2053): в DOM монтируется только видимое окно
 * + буфер `overscan`, сохраняя нативные `sticky`-колонки, горизонтальный скролл
 * и активный перенос DnD.
 */
export function StructureRowList({
  treeRows,
  noNodeRow,
  noNodeTasks,
  kindById,
  collapsed,
  noNodeCollapsed,
  fields,
  attributes,
  refs,
  grid,
  selection,
  dnd,
  target,
  actions,
  canEdit,
  onToggleBranch,
  onSelectNode,
  activeNodeId = null,
  onToggleNoNode,
  onOpenTask,
  onMoveTasks,
  onRemoveFromStructure,
  wrapText = false,
  stickyLayout,
  projectId,
  onRunFolderAction,
  nodeChatSummaryById,
  canOpenChat = false,
  onOpenNodeChat,
  scrollRef,
  loadingMoreTasks = false,
}: {
  treeRows: StructureRow[];
  noNodeRow: StructureNoNodeRow | null;
  noNodeTasks: StructureRow[];
  kindById: Map<string, NodeKind>;
  collapsed: ReadonlySet<string>;
  noNodeCollapsed: boolean;
  fields: readonly StructureField[];
  attributes: StructureAttributeDefs;
  refs: ReadonlyMap<string, CustomFieldRef>;
  grid: { templateColumns: string };
  selection: RowSelection;
  dnd: StructureDnd;
  target: StructureDnd['dropTarget'];
  actions: StructureMenuActions;
  canEdit: boolean;
  onToggleBranch: (id: string) => void;
  /** Выбор папки кликом (визуальный, без панели, #731). */
  onSelectNode: (id: string) => void;
  /** Активная (выбранная кликом) папка. */
  activeNodeId?: string | null;
  onToggleNoNode: () => void;
  onOpenTask: (id: string, anchor?: HTMLElement) => void;
  onMoveTasks: (ids: string[]) => void;
  onRemoveFromStructure: (id: string) => void;
  wrapText?: boolean;
  stickyLayout?: StickyColumnsLayout;
  projectId?: string;
  onRunFolderAction?: (node: ProjectNode, action: FolderAvailableAction) => void;
  /** Сводка чатов папок по `nodeId` (#2068). */
  nodeChatSummaryById?: ReadonlyMap<string, ProjectNodeSummaryItem>;
  /** Доступен ли чат папок текущему пользователю (#2068). */
  canOpenChat?: boolean;
  /** Открыть чат папки в Мессенджере (#2068). */
  onOpenNodeChat?: (node: ProjectNode) => void;
  /** Контейнер прокрутки таблицы для виртуализации крупных деревьев (#2053). */
  scrollRef?: RefObject<HTMLElement | null>;
  /** Идёт фоновая догрузка следующих страниц задач проекта (#2053). */
  loadingMoreTasks?: boolean;
}) {
  const zoneOf = (id: string) =>
    target && target.overId === `node:${id}` && !target.invalid ? target.zone : null;

  const selectedTaskIds = useMemo(
    () => [...selection.selected].filter((key) => key.startsWith('t:')).map((key) => key.slice(2)),
    [selection.selected],
  );

  // Плоский список всех отображаемых строк дерева: папки/задачи → «Без папки» → задачи вне структуры.
  const flatEntries = useMemo<FlatStructureEntry[]>(() => {
    const list: FlatStructureEntry[] = [];
    for (const row of treeRows) {
      if (row.kind === 'node') {
        list.push({ key: `n:${row.node.id}`, kind: 'node', row });
      } else if (row.kind === 'task') {
        list.push({
          key: `t:${row.task.id}`,
          kind: 'task',
          row,
          inStructure: row.task.nodeId !== null,
        });
      }
    }
    if (noNodeRow) {
      list.push({ key: 'no-node', kind: 'noNode', row: noNodeRow });
    }
    for (const row of noNodeTasks) {
      if (row.kind === 'task') {
        list.push({ key: `t:${row.task.id}`, kind: 'task', row, inStructure: false });
      }
    }
    return list;
  }, [treeRows, noNodeRow, noNodeTasks]);

  // Оценка высот строк (`h-12` = 3rem, `h-10` = 2.5rem) с учётом текущего `--ui-scale`.
  const virtualItems = useMemo<VirtualWindowItem[]>(() => {
    const rem = readRootFontSizePx();
    const rowHeightPx = 3 * rem;
    const noNodeHeightPx = 2.5 * rem;
    return flatEntries.map((entry) => ({
      key: entry.key,
      estimateHeight: entry.kind === 'noNode' ? noNodeHeightPx : rowHeightPx,
    }));
  }, [flatEntries]);

  // Удерживаем в DOM именно фактически схваченную строку DnD (включая любую строку мультивыбора, #2053).
  const pinnedKeys = useMemo<ReadonlySet<string> | undefined>(() => {
    if (dnd.activeId) {
      if (dnd.activeId.startsWith('node:')) return new Set([`n:${dnd.activeId.slice(5)}`]);
      if (dnd.activeId.startsWith('task:')) return new Set([`t:${dnd.activeId.slice(5)}`]);
    }
    if (!dnd.active) return undefined;
    if (dnd.active.kind === 'node') return new Set([`n:${dnd.active.nodeId}`]);
    const firstId = dnd.active.taskIds[0];
    return firstId ? new Set([`t:${firstId}`]) : undefined;
  }, [dnd.active, dnd.activeId]);

  const { startIndex, endIndex, topSpacerPx, bottomSpacerPx, pinnedIndices, getRowRef } =
    useStructureVirtualWindow({
      scrollRef,
      items: virtualItems,
      enabled: Boolean(scrollRef),
      pinnedKeys,
      measureVariableHeights: wrapText,
    });

  const renderTask = (row: StructureTaskRow, inStructure: boolean) => (
    <StructureTaskRowView
      key={row.task.id}
      row={row}
      collapsed={collapsed.has(row.task.id)}
      onToggle={() => onToggleBranch(row.task.id)}
      selected={selection.selected.has(`t:${row.task.id}`)}
      onToggleSelected={() => selection.toggle(`t:${row.task.id}`)}
      items={taskMenuItems(row.task.id, {
        open: (id, anchor) => onOpenTask(id, anchor),
        moveTasks: onMoveTasks,
        removeFromStructure: onRemoveFromStructure,
        inStructure,
        canMove: canEdit,
      })}
      onOpen={(anchor) => onOpenTask(row.task.id, anchor)}
      dragData={{
        kind: 'tasks',
        taskIds:
          selection.selected.has(`t:${row.task.id}`) && selectedTaskIds.length > 1
            ? selectedTaskIds
            : [row.task.id],
      }}
      isDragging={dnd.active?.kind === 'tasks' && dnd.active.taskIds.includes(row.task.id)}
      fields={fields}
      attributes={attributes}
      grid={grid}
      showSelection={canEdit}
      readOnly={!canEdit}
      wrapText={wrapText}
      stickyLayout={stickyLayout}
    />
  );

  const renderEntry = (entry: FlatStructureEntry, measure = true) => {
    const content =
      entry.kind === 'noNode' ? (
        <StructureNoNodeRowView
          key="no-node"
          count={entry.row.count}
          dropActive={target?.overId === 'no-node' && !target.invalid}
          collapsed={noNodeCollapsed}
          loadingMore={loadingMoreTasks}
          onToggle={onToggleNoNode}
        />
      ) : entry.kind === 'node' ? (
        <StructureNodeRowView
          key={entry.row.node.id}
          row={entry.row}
          kind={kindById.get(entry.row.node.kindId)}
          collapsed={collapsed.has(entry.row.node.id)}
          onToggle={() => onToggleBranch(entry.row.node.id)}
          selected={selection.selected.has(`n:${entry.row.node.id}`)}
          active={entry.row.node.id === activeNodeId}
          onToggleSelected={() => selection.toggle(`n:${entry.row.node.id}`)}
          onSelect={() => onSelectNode(entry.row.node.id)}
          items={nodeMenuItems(entry.row.node, actions, canEdit)}
          zone={zoneOf(entry.row.node.id)}
          invalid={target?.overId === `node:${entry.row.node.id}` && target.invalid}
          isDragging={dnd.active?.kind === 'node' && dnd.active.nodeId === entry.row.node.id}
          fields={fields}
          attributes={attributes}
          refs={refs}
          grid={grid}
          showSelection={canEdit}
          readOnly={!canEdit}
          wrapText={wrapText}
          stickyLayout={stickyLayout}
          projectId={projectId}
          onRunFolderAction={onRunFolderAction}
          chatSummary={nodeChatSummaryById?.get(entry.row.node.id)}
          canOpenChat={canOpenChat}
          onOpenChat={onOpenNodeChat ? () => onOpenNodeChat(entry.row.node) : undefined}
          onOpenProperties={() => actions.properties(entry.row.node)}
        />
      ) : (
        renderTask(entry.row, entry.inStructure)
      );

    if (!measure || !getRowRef) return content;
    return (
      <div key={entry.key} ref={getRowRef(entry.key)}>
        {content}
      </div>
    );
  };

  const visibleSlice = flatEntries.slice(startIndex, endIndex);

  return (
    <>
      {topSpacerPx > 0 ? (
        <div aria-hidden data-structure-spacer="top" style={{ height: topSpacerPx }} />
      ) : null}
      {visibleSlice.map((entry) => renderEntry(entry, true))}
      {bottomSpacerPx > 0 ? (
        <div aria-hidden data-structure-spacer="bottom" style={{ height: bottomSpacerPx }} />
      ) : null}
      {pinnedIndices.length > 0 ? (
        <div aria-hidden className="pointer-events-none fixed -top-[9999px] left-0 opacity-0">
          {pinnedIndices.map((idx) => renderEntry(flatEntries[idx]!, false))}
        </div>
      ) : null}
    </>
  );
}
