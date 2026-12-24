import { useCallback } from 'react';
import { useDraggable, useDroppable } from '@dnd-kit/core';
import { ChevronDown, ChevronRight, Folder, FolderOpen, Star } from 'lucide-react';
import { type ReportFolder, type ReportSection, type ReportSummary } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { WIDGET_ICON_MAP } from '../../../shared/dashboard/index.js';
import { ReportFolderContextMenu, ReportItemContextMenu } from './report-tree-context-menu.js';
import { canMoveReport, useReportHoverPrefetch } from './report-tree-dnd.js';

/** Базовый левый отступ дерева в пикселях (1-в-1 с эталоном `KbTreeBranchView`). */
const TREE_BASE_PAD_PX = 6;
/** Шаг вложенности на один уровень (1-в-1 с `KbTreeBranchView`: значок ребёнка всегда правее родителя). */
const TREE_INDENT_PX = 16;

/** Общий набор обработчиков и контекста для узлов дерева папок и отчётов. */
export interface ReportTreeNodeActions {
  section: ReportSection;
  selectedReportId: string | undefined;
  hasAnyFolders: boolean;
  isTreeDragging?: boolean;
  canCreateReport: boolean;
  canCreateFolder: boolean;
  onSelectReport: (id: string) => void;
  onPrefetchReport?: (id: string) => void;
  onToggleFavorite: (report: ReportSummary) => void;
  onDuplicateReport: (report: ReportSummary) => void;
  onRenameReport: (report: ReportSummary) => void;
  onShareReport: (report: ReportSummary) => void;
  onMoveReportToFolder: (report: ReportSummary, folderId: string | null) => void;
  onMoveFolderToParent?: (folder: ReportFolder, parentId: string | null) => void;
  onDeleteReport: (report: ReportSummary) => void;
  onCreateReport: (folderId?: string | null) => void;
  onCreateFolder: (parentId?: string | null) => void;
  onRenameFolder: (folder: ReportFolder) => void;
  onDeleteFolder: (folder: ReportFolder) => void;
}

export interface ReportTreeRowProps {
  report: ReportSummary;
  actions: ReportTreeNodeActions;
  depth?: number;
  flatSection?: boolean;
}

/** Внутреннее представление строки отчёта (без DnD-хуков, чтобы «Избранное» не конфликтовало по ID с деревом). */
function ReportTreeRowView({
  report,
  actions,
  depth = 0,
  flatSection = false,
  rowRef,
  dragAttributes,
  dragListeners,
  isDragging = false,
  isOver = false,
}: ReportTreeRowProps & {
  rowRef?: (el: HTMLDivElement | null) => void;
  dragAttributes?: Record<string, unknown>;
  dragListeners?: Record<string, unknown>;
  isDragging?: boolean;
  isOver?: boolean;
}) {
  const Icon = WIDGET_ICON_MAP[report.icon] ?? WIDGET_ICON_MAP.chart;
  const isActive = report.id === actions.selectedReportId;
  // Избранный отчёт из другой вкладки нельзя переносить в корень текущей секции.
  const canMoveToRoot =
    report.section === actions.section && canMoveReport(report, actions.canCreateFolder);
  // Слот под шеврон гарантирует, что иконка дочернего отчёта стоит строго правее иконки папки.
  const reserveSlot = !flatSection && (actions.hasAnyFolders || depth > 0);
  const padLeft = reserveSlot ? TREE_BASE_PAD_PX + depth * TREE_INDENT_PX : 10;
  const { schedule: scheduleHoverPrefetch, cancel: cancelHoverPrefetch } = useReportHoverPrefetch(
    report.id,
    actions.onPrefetchReport,
    actions.isTreeDragging,
  );

  return (
    <ReportItemContextMenu
      report={report}
      section={actions.section}
      canMoveToRoot={canMoveToRoot}
      onToggleFavorite={actions.onToggleFavorite}
      onDuplicateReport={actions.onDuplicateReport}
      onRenameReport={actions.onRenameReport}
      onShareReport={actions.onShareReport}
      onMoveReportToFolder={actions.onMoveReportToFolder}
      onDeleteReport={actions.onDeleteReport}
    >
      <div
        ref={rowRef}
        className={cn(
          'group flex h-9 items-center justify-between gap-1 rounded-lg pr-2 text-sm transition-colors',
          isActive
            ? 'bg-accent font-medium text-foreground'
            : 'text-foreground/85 hover:bg-accent/50',
          isDragging && 'opacity-40',
          isOver && 'ring-1 ring-primary',
        )}
      >
        <button
          type="button"
          {...dragAttributes}
          {...dragListeners}
          style={{ paddingLeft: `${padLeft}px` }}
          onClick={() => {
            cancelHoverPrefetch();
            actions.onSelectReport(report.id);
          }}
          onMouseEnter={scheduleHoverPrefetch}
          onMouseLeave={cancelHoverPrefetch}
          onFocus={() => {
            if (!actions.isTreeDragging) actions.onPrefetchReport?.(report.id);
          }}
          title={report.title}
          className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left select-none"
        >
          {reserveSlot ? <span aria-hidden="true" className="size-4 shrink-0" /> : null}
          <Icon className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
          <span className="truncate leading-normal">{report.title}</span>
        </button>

        {report.isFavorite ? (
          <Star className="size-3 shrink-0 fill-warning text-warning" aria-hidden="true" />
        ) : null}
      </div>
    </ReportItemContextMenu>
  );
}

/** Обёртка с `@dnd-kit` только для узлов основного дерева (не для плоских секций «Избранное» / «Поделились со мной»). */
function DraggableReportTreeRow(props: ReportTreeRowProps) {
  const { report, actions } = props;
  const dndEnabled = canMoveReport(report, actions.canCreateFolder);
  const {
    attributes,
    listeners,
    setNodeRef: setDragRef,
    isDragging,
  } = useDraggable({ id: `report:${report.id}`, disabled: !dndEnabled });
  const { setNodeRef: setDropRef, isOver } = useDroppable({ id: `report:${report.id}` });
  const setRowRef = useCallback(
    (el: HTMLDivElement | null) => {
      setDragRef(el);
      setDropRef(el);
    },
    [setDragRef, setDropRef],
  );
  return (
    <ReportTreeRowView
      {...props}
      rowRef={setRowRef}
      dragAttributes={dndEnabled ? (attributes as unknown as Record<string, unknown>) : undefined}
      dragListeners={dndEnabled ? (listeners as unknown as Record<string, unknown>) : undefined}
      isDragging={isDragging}
      isOver={isOver}
    />
  );
}

/**
 * Строка одного отчёта в левом дереве (#1466, 1-в-1 с `KbTreeBranchView`):
 * - 100% площади подсвеченной строки кликабельно (`h-full` + `paddingLeft` внутри `<button>`);
 * - перетаскивание (`@dnd-kit`) активно только в основном дереве без коллизий с «Избранным»;
 * - действия доступны по ПКМ (`ContextMenu`), без кнопки `...`, крадущей ширину названий.
 */
export function ReportTreeRow(props: ReportTreeRowProps) {
  return props.flatSection ? (
    <ReportTreeRowView {...props} />
  ) : (
    <DraggableReportTreeRow {...props} />
  );
}

export interface ReportTreeFolderBranchProps {
  parentId: string | null;
  depth: number;
  folders: ReportFolder[];
  ownReports: ReportSummary[];
  collapsedFolders: Record<string, boolean>;
  searchQuery: string;
  actions: ReportTreeNodeActions;
  onToggleCollapse: (folderId: string) => void;
}

/** Один узел папки с поддержкой DnD и ПКМ-меню (1-в-1 с `KbTreeBranchView` + `KbTreeNodeContextMenu`). */
function ReportTreeFolderItem({
  folder,
  depth,
  collapsed,
  folders,
  ownReports,
  collapsedFolders,
  searchQuery,
  actions,
  onToggleCollapse,
}: {
  folder: ReportFolder;
  depth: number;
  collapsed: boolean;
  folders: ReportFolder[];
  ownReports: ReportSummary[];
  collapsedFolders: Record<string, boolean>;
  searchQuery: string;
  actions: ReportTreeNodeActions;
  onToggleCollapse: (folderId: string) => void;
}) {
  const folderReports = ownReports.filter((r) => r.folderId === folder.id);
  const padLeft = TREE_BASE_PAD_PX + depth * TREE_INDENT_PX;
  const {
    attributes,
    listeners,
    setNodeRef: setDragRef,
    isDragging,
  } = useDraggable({ id: `folder:${folder.id}`, disabled: !actions.canCreateFolder });
  const { setNodeRef: setDropRef, isOver } = useDroppable({ id: `folder:${folder.id}` });
  const setRowRef = useCallback(
    (el: HTMLDivElement | null) => {
      setDragRef(el);
      setDropRef(el);
    },
    [setDragRef, setDropRef],
  );

  return (
    <div>
      <ReportFolderContextMenu
        folder={folder}
        canCreateReport={actions.canCreateReport}
        canCreateFolder={actions.canCreateFolder}
        onCreateReport={actions.onCreateReport}
        onCreateFolder={actions.onCreateFolder}
        onRenameFolder={actions.onRenameFolder}
        onDeleteFolder={actions.onDeleteFolder}
      >
        <div
          ref={setRowRef}
          className={cn(
            'group flex h-9 items-center justify-between gap-1 rounded-lg pr-2 text-sm text-foreground/85 transition-colors hover:bg-accent/50',
            isDragging && 'opacity-40',
            isOver && 'bg-primary/10 ring-1 ring-primary',
          )}
        >
          <button
            type="button"
            {...(actions.canCreateFolder ? attributes : undefined)}
            {...(actions.canCreateFolder ? listeners : undefined)}
            style={{ paddingLeft: `${padLeft}px` }}
            onClick={() => onToggleCollapse(folder.id)}
            title={folder.name}
            className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1 text-left select-none"
          >
            <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
              {collapsed ? (
                <ChevronRight className="size-3.5" />
              ) : (
                <ChevronDown className="size-3.5" />
              )}
            </span>
            <span className="flex min-w-0 flex-1 items-center gap-1.5">
              {collapsed ? (
                <Folder className="size-4 shrink-0 text-muted-foreground" />
              ) : (
                <FolderOpen className="size-4 shrink-0 text-muted-foreground" />
              )}
              <span className="truncate leading-normal font-medium">{folder.name}</span>
            </span>
          </button>
        </div>
      </ReportFolderContextMenu>
      {!collapsed ? (
        <div className="space-y-0.5">
          <ReportTreeFolderBranch
            parentId={folder.id}
            depth={depth + 1}
            folders={folders}
            ownReports={ownReports}
            collapsedFolders={collapsedFolders}
            searchQuery={searchQuery}
            actions={actions}
            onToggleCollapse={onToggleCollapse}
          />
          {folderReports.map((rep) => (
            <ReportTreeRow key={rep.id} report={rep} actions={actions} depth={depth + 1} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Рекурсивная ветка папок и вложенных отчётов в левом дереве. */
export function ReportTreeFolderBranch({
  parentId,
  depth,
  folders,
  ownReports,
  collapsedFolders,
  searchQuery,
  actions,
  onToggleCollapse,
}: ReportTreeFolderBranchProps) {
  const childFolders = folders.filter((f) => (f.parentId ?? null) === parentId);

  return (
    <>
      {childFolders.map((folder) => (
        <ReportTreeFolderItem
          key={folder.id}
          folder={folder}
          depth={depth}
          collapsed={collapsedFolders[folder.id] === true && !searchQuery}
          folders={folders}
          ownReports={ownReports}
          collapsedFolders={collapsedFolders}
          searchQuery={searchQuery}
          actions={actions}
          onToggleCollapse={onToggleCollapse}
        />
      ))}
    </>
  );
}
