import { Fragment } from 'react';
import { ChevronDown, ChevronRight, MoreHorizontal, Zap } from 'lucide-react';
import type { FolderAvailableAction, NodeKind, ProjectNode, TaskListItem } from '@nodus/contracts';
import { isCompletedState, ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { withoutPatronymic } from '../../../../shared/lib/format.js';
import { useLongPress } from '../../../../shared/lib/use-long-press.js';
import { AdaptiveSheet } from '../../../../shared/ui/adaptive-sheet.js';
import { stageTone } from '../../../../shared/ui/board/stage-tone.js';
import { NodeKindTile } from '../../../../shared/ui/node-kind-icon.js';
import type { RowMenuItem } from '../../../../shared/views/row-menu.js';
import { useFolderActions } from '../api/folder-actions-api.js';
import type { StructureRow } from '../lib/structure-tree.js';

/** Максимальная визуальная глубина отступа на узком экране. */
export const MAX_MOBILE_DEPTH = 5;
export const MOBILE_INDENT_PX = 16;

/** Не запускать удержание, если палец попал на вспомогательную кнопку строки (стрелка ветки / `⋯`). */
export function isNotRowControl(target: EventTarget | null): boolean {
  return !(target instanceof Element && target.closest('[data-mobile-row-control]'));
}

export type MobileMenuTarget =
  | { kind: 'node'; node: ProjectNode; hasFolderActions: boolean }
  | { kind: 'task'; task: TaskListItem; inStructure: boolean };

/** Крупная тач-кнопка внутри мобильной шторки действий структуры. */
function MobileSheetActionRow({ item, onClose }: { item: RowMenuItem; onClose: () => void }) {
  return (
    <button
      type="button"
      onClick={() => {
        onClose();
        item.onSelect();
      }}
      className={cn(
        'flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium transition-colors active:bg-accent',
        item.danger ? 'text-destructive' : 'text-foreground',
      )}
    >
      {item.icon ? <span className="shrink-0">{item.icon}</span> : null}
      <span className="min-w-0 flex-1 truncate">{item.label}</span>
    </button>
  );
}

/** Ленивые действия папки внутри открытой мобильной шторки. */
function MobileFolderActionRows({
  projectId,
  node,
  hasOtherItems,
  onRun,
  onClose,
}: {
  projectId: string;
  node: ProjectNode;
  hasOtherItems: boolean;
  onRun: (node: ProjectNode, action: FolderAvailableAction) => void;
  onClose: () => void;
}) {
  const query = useFolderActions(projectId, node.id, true);
  const actions = query.data ?? [];
  if (query.isLoading) {
    return (
      <div className="px-3.5 py-2.5 text-sm text-muted-foreground">
        {ui.nodeKinds.actions.loadingActions}
      </div>
    );
  }
  if (actions.length === 0) return null;
  return (
    <>
      {actions.map((action) => (
        <button
          key={action.id}
          type="button"
          onClick={() => {
            onClose();
            onRun(node, action);
          }}
          className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium text-foreground transition-colors active:bg-accent"
        >
          <Zap className="size-4 shrink-0 text-primary" strokeWidth={1.75} aria-hidden />
          <span className="min-w-0 flex-1 truncate">{action.name}</span>
        </button>
      ))}
      {hasOtherItems ? <div className="my-1 h-px bg-border" /> : null}
    </>
  );
}

/** Строка папки в мобильном дереве структуры: тап — свойства, удержание/`⋯` — шторка действий. */
export function MobileStructureNodeRow({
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
  if (row.subtree.taskCount > 0)
    metaParts.push(`${row.subtree.doneCount}/${row.subtree.taskCount}`);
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
      className="flex min-h-14 select-none items-center gap-1 border-b border-border/60 py-2 pr-2 transition-colors active:bg-accent/50"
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
          className="flex h-9 w-6 shrink-0 items-center justify-center rounded-lg text-muted-foreground active:bg-accent active:text-foreground"
        >
          {isCollapsed ? (
            <ChevronRight className="size-4" strokeWidth={1.75} />
          ) : (
            <ChevronDown className="size-4" strokeWidth={1.75} />
          )}
        </button>
      ) : (
        <span className="w-6 shrink-0" aria-hidden />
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

/** Строка задачи-листа в мобильном списке структуры (без таблицы и чекбоксов). */
export function MobileStructureTaskRow({
  task,
  depth,
  onOpen,
  onOpenMenu,
}: {
  task: TaskListItem;
  depth: number;
  onOpen: () => void;
  onOpenMenu: () => void;
}) {
  const tone = stageTone[task.stage.color];
  // Завершённые задачи в структуре отображаются зачёркнутыми, отклонённые — нет (#2053).
  const done = isCompletedState(task.stage.systemState, task.stage.outcome);
  // Папка на глубине d: 8 + d*16 (отступ) + 24 (стрелка) + 4 (gap) + 32 (иконка) = 68 + d*16.
  // Задача внутри папки d имеет depth = d + 1, поэтому 52 + depth*16 = 68 + d*16 —
  // задача всегда начинается строго правее иконки своей папки; в «Без папки» (depth = 0) — 16px.
  const paddingLeft = depth > 0 ? 52 + Math.min(depth, MAX_MOBILE_DEPTH) * MOBILE_INDENT_PX : 16;
  const assignee = task.assignee ? withoutPatronymic(task.assignee.displayName) : null;
  const longPress = useLongPress(() => onOpenMenu(), { canStart: isNotRowControl });

  return (
    <div
      data-mobile-structure-task={task.id}
      {...longPress}
      onContextMenu={(event) => {
        event.preventDefault();
        onOpenMenu();
      }}
      style={{ paddingLeft: `${paddingLeft}px` }}
      className="flex min-h-13 select-none items-center gap-2.5 border-b border-border/50 pr-2 py-2 transition-colors active:bg-accent/50"
    >
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
      >
        <span aria-hidden className={cn('size-2 shrink-0 rounded-full', tone.dot)} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span
            className={cn(
              'truncate text-sm',
              done ? 'text-muted-foreground line-through' : 'text-foreground',
            )}
          >
            {task.title}
          </span>
          <span className="flex items-center gap-1.5 truncate text-xs text-muted-foreground">
            <span className="truncate">{task.stage.name}</span>
            {assignee ? (
              <>
                <span aria-hidden>·</span>
                <span className="truncate">{assignee}</span>
              </>
            ) : null}
          </span>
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

/** Мобильная шторка действий строки структуры (крупные тач-кнопки вместо мелкого контекстного меню). */
export function MobileStructureActionSheet({
  projectId,
  target,
  title,
  items,
  onRunFolderAction,
  onClose,
}: {
  projectId: string;
  target: MobileMenuTarget | null;
  title: string;
  items: readonly RowMenuItem[];
  onRunFolderAction: (node: ProjectNode, action: FolderAvailableAction) => void;
  onClose: () => void;
}) {
  return (
    <AdaptiveSheet
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={title}
    >
      <div className="flex flex-col gap-0.5 p-2">
        {target?.kind === 'node' && target.hasFolderActions ? (
          <MobileFolderActionRows
            projectId={projectId}
            node={target.node}
            hasOtherItems={items.length > 0}
            onRun={onRunFolderAction}
            onClose={onClose}
          />
        ) : null}
        {items.map((item) => (
          <Fragment key={item.id}>
            {item.separatorBefore ? <div className="my-1 h-px bg-border" /> : null}
            <MobileSheetActionRow item={item} onClose={onClose} />
          </Fragment>
        ))}
      </div>
    </AdaptiveSheet>
  );
}
