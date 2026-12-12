import {
  ui,
  type CreateReportBody,
  type ReportFolder,
  type ReportSection,
  type ReportSummary,
} from '@nodus/contracts';

import { ReportCreateDialog } from '../components/report-create-dialog.js';
import { DeleteFolderDialog, DeleteReportDialog } from '../components/report-delete-dialog.js';
import { ReportNameDialog } from '../components/report-folder-dialog.js';
import type { PreviewOption } from '../components/report-header.js';
import { ReportShareDialog } from '../components/report-share-dialog.js';
import type { NameDialogState } from './use-report-workspace-actions.js';

/** Демо-проекты для предпросмотра контекста проектного шаблона отчёта. */
export const DEMO_PREVIEW_PROJECTS: readonly PreviewOption[] = [
  { id: '00000000-0000-4000-8000-000000000101', name: 'ЖК «Северный берег», корпус 4' },
  { id: '00000000-0000-4000-8000-000000000102', name: 'Бизнес-центр на пр. Победителей' },
  { id: '00000000-0000-4000-8000-000000000103', name: 'Школа на 1020 мест, мкр. Лошица' },
];

/** Демо-портфели для предпросмотра контекста портфельного шаблона отчёта. */
export const DEMO_PREVIEW_PORTFOLIOS: readonly PreviewOption[] = [
  { id: 'all', name: ui.reports.header.selectPortfolioPlaceholder },
  { id: '00000000-0000-4000-8000-000000000201', name: 'Жилое строительство' },
  { id: '00000000-0000-4000-8000-000000000202', name: 'Общественные здания' },
  { id: '00000000-0000-4000-8000-000000000203', name: 'Промышленные объекты' },
];

export interface ReportWorkspaceDialogsProps {
  folders: ReportFolder[];
  templates: ReportSummary[];
  createOpen: boolean;
  setCreateOpen: (open: boolean) => void;
  createSection: ReportSection;
  createFolderId: string | null;
  createTemplateId: string | null;
  createPending: boolean;
  onCreateSubmit: (body: CreateReportBody) => void;
  shareTarget: { id: string; title: string } | null;
  setShareTarget: (target: { id: string; title: string } | null) => void;
  deleteReportTarget: ReportSummary | null;
  setDeleteReportTarget: (target: ReportSummary | null) => void;
  deleteReportPending: boolean;
  onDeleteReportConfirm: (rep: ReportSummary) => void;
  deleteFolderTarget: ReportFolder | null;
  setDeleteFolderTarget: (target: ReportFolder | null) => void;
  deleteFolderPending: boolean;
  onDeleteFolderConfirm: (folder: ReportFolder) => void;
  nameDialog: NameDialogState;
  setNameDialog: (state: NameDialogState) => void;
  namePending: boolean;
  onNameSubmit: (name: string) => void;
}

/** Набор модальных диалогов рабочего пространства «Отчёты» (создание, переименование, шаринг, удаление). */
export function ReportWorkspaceDialogs({
  folders,
  templates,
  createOpen,
  setCreateOpen,
  createSection,
  createFolderId,
  createTemplateId,
  createPending,
  onCreateSubmit,
  shareTarget,
  setShareTarget,
  deleteReportTarget,
  setDeleteReportTarget,
  deleteReportPending,
  onDeleteReportConfirm,
  deleteFolderTarget,
  setDeleteFolderTarget,
  deleteFolderPending,
  onDeleteFolderConfirm,
  nameDialog,
  setNameDialog,
  namePending,
  onNameSubmit,
}: ReportWorkspaceDialogsProps) {
  return (
    <>
      <ReportCreateDialog
        open={createOpen}
        section={createSection}
        folders={folders}
        templates={templates}
        initialFolderId={createFolderId}
        initialTemplateId={createTemplateId}
        pending={createPending}
        onOpenChange={setCreateOpen}
        onSubmit={onCreateSubmit}
      />

      <ReportShareDialog
        reportId={shareTarget?.id ?? null}
        reportTitle={shareTarget?.title ?? ''}
        onClose={() => setShareTarget(null)}
      />

      <DeleteReportDialog
        report={deleteReportTarget}
        pending={deleteReportPending}
        onClose={() => setDeleteReportTarget(null)}
        onConfirm={onDeleteReportConfirm}
      />

      <DeleteFolderDialog
        folder={deleteFolderTarget}
        pending={deleteFolderPending}
        onClose={() => setDeleteFolderTarget(null)}
        onConfirm={onDeleteFolderConfirm}
      />

      <ReportNameDialog
        open={nameDialog !== null}
        title={
          nameDialog?.kind === 'create_folder'
            ? ui.reports.dialogs.folderCreateTitle
            : nameDialog?.kind === 'rename_folder'
              ? ui.reports.dialogs.folderRenameTitle
              : ui.reports.tree.rename
        }
        label={
          nameDialog?.kind === 'rename_report'
            ? ui.reports.dialogs.fieldTitle
            : ui.reports.dialogs.folderNameLabel
        }
        initialName={
          nameDialog?.kind === 'rename_folder'
            ? nameDialog.folder.name
            : nameDialog?.kind === 'rename_report'
              ? nameDialog.report.title
              : ''
        }
        pending={namePending}
        onOpenChange={(v) => !v && setNameDialog(null)}
        onSubmit={onNameSubmit}
      />
    </>
  );
}
