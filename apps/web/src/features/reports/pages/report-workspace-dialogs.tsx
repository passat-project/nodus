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
import { ReportShareDialog } from '../components/report-share-dialog.js';
import type { NameDialogState } from './use-report-workspace-actions.js';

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
  shareTarget: { id: string; title: string; section: ReportSection } | null;
  setShareTarget: (target: { id: string; title: string; section: ReportSection } | null) => void;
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
        reportSection={shareTarget?.section}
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
        maxLength={nameDialog?.kind === 'rename_report' ? 120 : 80}
        pending={namePending}
        onOpenChange={(v) => !v && setNameDialog(null)}
        onSubmit={onNameSubmit}
      />
    </>
  );
}
