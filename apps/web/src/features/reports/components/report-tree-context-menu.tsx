import type { ReactNode } from 'react';
import { Copy, Folder, FolderPlus, Pencil, Plus, Share2, Star, Trash2 } from 'lucide-react';
import { ui, type ReportFolder, type ReportSection, type ReportSummary } from '@nodus/contracts';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@nodus/ui/components/context-menu';

/** ПКМ-меню строки отчёта (1-в-1 с `KbTreeNodeContextMenu`, без кнопок `...`). */
export function ReportItemContextMenu({
  report,
  section,
  canMoveToRoot,
  onToggleFavorite,
  onDuplicateReport,
  onRenameReport,
  onShareReport,
  onMoveReportToFolder,
  onDeleteReport,
  children,
}: {
  report: ReportSummary;
  section: ReportSection;
  /** Совпадает с серверным правилом `assertCanMoveReportFolder` (исключает 403 при клике). */
  canMoveToRoot: boolean;
  onToggleFavorite: (report: ReportSummary) => void;
  onDuplicateReport: (report: ReportSummary) => void;
  onRenameReport: (report: ReportSummary) => void;
  onShareReport: (report: ReportSummary) => void;
  onMoveReportToFolder: (report: ReportSummary, folderId: string | null) => void;
  onDeleteReport: (report: ReportSummary) => void;
  children: ReactNode;
}) {
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className="w-52">
        <ContextMenuItem onSelect={() => onToggleFavorite(report)}>
          <Star className="size-4" />
          {report.isFavorite ? ui.reports.tree.removeFavorite : ui.reports.tree.addFavorite}
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => onDuplicateReport(report)}>
          <Copy className="size-4" />
          {ui.reports.tree.duplicate}
        </ContextMenuItem>
        {report.canEdit ? (
          <ContextMenuItem onSelect={() => onRenameReport(report)}>
            <Pencil className="size-4" />
            {ui.reports.tree.rename}
          </ContextMenuItem>
        ) : null}
        {report.canShare && section !== 'templates' ? (
          <ContextMenuItem onSelect={() => onShareReport(report)}>
            <Share2 className="size-4" />
            {ui.reports.tree.share}
          </ContextMenuItem>
        ) : null}
        {canMoveToRoot && report.folderId ? (
          <ContextMenuItem onSelect={() => onMoveReportToFolder(report, null)}>
            <Folder className="size-4" />
            {ui.reports.tree.moveToRoot}
          </ContextMenuItem>
        ) : null}
        {report.canDelete ? (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem variant="destructive" onSelect={() => onDeleteReport(report)}>
              <Trash2 className="size-4" />
              {ui.reports.tree.delete}
            </ContextMenuItem>
          </>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** ПКМ-меню узла папки отчётов (1-в-1 с `KbTreeNodeContextMenu`). */
export function ReportFolderContextMenu({
  folder,
  canCreateReport,
  canCreateFolder,
  onCreateReport,
  onCreateFolder,
  onRenameFolder,
  onDeleteFolder,
  children,
}: {
  folder: ReportFolder;
  canCreateReport: boolean;
  canCreateFolder: boolean;
  onCreateReport: (folderId?: string | null) => void;
  onCreateFolder: (parentId?: string | null) => void;
  onRenameFolder: (folder: ReportFolder) => void;
  onDeleteFolder: (folder: ReportFolder) => void;
  children: ReactNode;
}) {
  if (!canCreateFolder) return <>{children}</>;
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className="w-52">
        {canCreateReport ? (
          <ContextMenuItem onSelect={() => onCreateReport(folder.id)}>
            <Plus className="size-4" />
            {ui.reports.tree.createReport}
          </ContextMenuItem>
        ) : null}
        <ContextMenuItem onSelect={() => onCreateFolder(folder.id)}>
          <FolderPlus className="size-4" />
          {ui.reports.tree.createFolder}
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => onRenameFolder(folder)}>
          <Pencil className="size-4" />
          {ui.reports.tree.rename}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem variant="destructive" onSelect={() => onDeleteFolder(folder)}>
          <Trash2 className="size-4" />
          {ui.reports.tree.delete}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
