import {
  ChevronDown,
  ChevronRight,
  Copy,
  Folder,
  FolderOpen,
  FolderPlus,
  MoreHorizontal,
  Pencil,
  Plus,
  Share2,
  Star,
  Trash2,
} from 'lucide-react';
import { ui, type ReportFolder, type ReportSection, type ReportSummary } from '@nodus/contracts';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { cn } from '@nodus/ui/lib/utils';

import { WIDGET_ICON_MAP } from '../../../shared/dashboard/index.js';

/** Базовый левый отступ дерева в пикселях (1-в-1 с эталоном `KbTreeBranchView`). */
const TREE_BASE_PAD_PX = 6;
/** Шаг вложенности на один уровень (1-в-1 с `KbTreeBranchView`: значок ребёнка всегда правее родителя). */
const TREE_INDENT_PX = 16;

/** Общий набор обработчиков и контекста для узлов дерева папок и отчётов. */
export interface ReportTreeNodeActions {
  section: ReportSection;
  selectedReportId: string | undefined;
  hasAnyFolders: boolean;
  canCreateReport: boolean;
  canCreateFolder: boolean;
  onSelectReport: (id: string) => void;
  onPrefetchReport?: (id: string) => void;
  onToggleFavorite: (report: ReportSummary) => void;
  onDuplicateReport: (report: ReportSummary) => void;
  onRenameReport: (report: ReportSummary) => void;
  onShareReport: (report: ReportSummary) => void;
  onMoveReportToFolder: (report: ReportSummary, folderId: string | null) => void;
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

/** Строка одного отчёта в левом дереве с контекстным меню действий. */
export function ReportTreeRow({
  report,
  actions,
  depth = 0,
  flatSection = false,
}: ReportTreeRowProps) {
  const Icon = WIDGET_ICON_MAP[report.icon] ?? WIDGET_ICON_MAP.chart;
  const isActive = report.id === actions.selectedReportId;
  // Слот под шеврон гарантирует, что иконка дочернего отчёта стоит строго правее иконки папки.
  const reserveSlot = !flatSection && (actions.hasAnyFolders || depth > 0);
  const padLeft = reserveSlot ? TREE_BASE_PAD_PX + depth * TREE_INDENT_PX : 10;

  return (
    <div
      className={cn(
        'group flex h-9 items-center justify-between gap-1 rounded-lg pr-1.5 text-sm transition-colors',
        isActive
          ? 'bg-accent font-medium text-foreground'
          : 'text-foreground/85 hover:bg-accent/50',
      )}
    >
      {/* Кликабельная зона занимает 100% высоты и ширины строки вместе с левым отступом (правило зеркала, #1466). */}
      <button
        type="button"
        style={{ paddingLeft: `${padLeft}px` }}
        onClick={() => actions.onSelectReport(report.id)}
        onMouseEnter={() => actions.onPrefetchReport?.(report.id)}
        onFocus={() => actions.onPrefetchReport?.(report.id)}
        title={report.title}
        className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left select-none"
      >
        {reserveSlot ? <span aria-hidden="true" className="size-4 shrink-0" /> : null}
        <Icon className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
        <span className="truncate leading-normal">{report.title}</span>
      </button>

      <div className="flex shrink-0 items-center gap-0.5">
        {report.isFavorite ? (
          <Star className="size-3 fill-warning text-warning" aria-hidden="true" />
        ) : null}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={ui.reports.aria.reportActions}
              onClick={(e) => e.stopPropagation()}
              className="flex size-6 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground group-hover:opacity-100 focus:opacity-100 data-[state=open]:opacity-100"
            >
              <MoreHorizontal className="size-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-auto min-w-48">
            <DropdownMenuItem onSelect={() => actions.onToggleFavorite(report)}>
              <Star className="mr-2 size-4" />
              {report.isFavorite ? ui.reports.tree.removeFavorite : ui.reports.tree.addFavorite}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => actions.onDuplicateReport(report)}>
              <Copy className="mr-2 size-4" />
              {ui.reports.tree.duplicate}
            </DropdownMenuItem>
            {report.canEdit ? (
              <DropdownMenuItem onSelect={() => actions.onRenameReport(report)}>
                <Pencil className="mr-2 size-4" />
                {ui.reports.tree.rename}
              </DropdownMenuItem>
            ) : null}
            {report.canShare && actions.section !== 'templates' ? (
              <DropdownMenuItem onSelect={() => actions.onShareReport(report)}>
                <Share2 className="mr-2 size-4" />
                {ui.reports.tree.share}
              </DropdownMenuItem>
            ) : null}
            {report.canEdit && report.folderId ? (
              <DropdownMenuItem onSelect={() => actions.onMoveReportToFolder(report, null)}>
                <Folder className="mr-2 size-4" />
                {ui.reports.tree.moveToRoot}
              </DropdownMenuItem>
            ) : null}
            {report.canDelete ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onSelect={() => actions.onDeleteReport(report)}
                  className="text-danger focus:text-danger"
                >
                  <Trash2 className="mr-2 size-4" />
                  {ui.reports.tree.delete}
                </DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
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
      {childFolders.map((folder) => {
        const collapsed = collapsedFolders[folder.id] === true && !searchQuery;
        const folderReports = ownReports.filter((r) => r.folderId === folder.id);
        const padLeft = TREE_BASE_PAD_PX + depth * TREE_INDENT_PX;
        return (
          <div key={folder.id}>
            <div className="group flex h-9 items-center justify-between gap-1 rounded-lg pr-1.5 text-sm text-foreground/85 transition-colors hover:bg-accent/50">
              <button
                type="button"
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

              {actions.canCreateFolder ? (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      aria-label={ui.reports.aria.folderActions}
                      className="flex size-6 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground group-hover:opacity-100 focus:opacity-100 data-[state=open]:opacity-100"
                    >
                      <MoreHorizontal className="size-4" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-auto min-w-48">
                    {actions.canCreateReport ? (
                      <DropdownMenuItem onSelect={() => actions.onCreateReport(folder.id)}>
                        <Plus className="mr-2 size-4" />
                        {ui.reports.tree.createReport}
                      </DropdownMenuItem>
                    ) : null}
                    <DropdownMenuItem onSelect={() => actions.onCreateFolder(folder.id)}>
                      <FolderPlus className="mr-2 size-4" />
                      {ui.reports.tree.createFolder}
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => actions.onRenameFolder(folder)}>
                      <Pencil className="mr-2 size-4" />
                      {ui.reports.tree.rename}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      onSelect={() => actions.onDeleteFolder(folder)}
                      className="text-danger focus:text-danger"
                    >
                      <Trash2 className="mr-2 size-4" />
                      {ui.reports.tree.delete}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}
            </div>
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
      })}
    </>
  );
}
