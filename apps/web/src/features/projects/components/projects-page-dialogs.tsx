import type { ProjectListItem } from '@nodus/contracts';

import type { PortfolioFolder } from '../lib/portfolio-folders.js';
import { PortfolioDeleteDialog, PortfolioRenameDialog } from './portfolio-dialogs.js';
import { ProjectArchiveDialog } from './project-archive-dialog.js';

/**
 * Модальные окна журнала проектов (#559): подтверждение архивирования проекта,
 * переименование и удаление портфеля.
 */
export function ProjectsPageDialogs({
  archiveTarget,
  onCancelArchive,
  onConfirmArchive,
  renameFolderTarget,
  onCancelRenameFolder,
  onConfirmRenameFolder,
  deleteFolderTarget,
  onCancelDeleteFolder,
  onConfirmDeleteFolder,
}: {
  archiveTarget: ProjectListItem | null;
  onCancelArchive: () => void;
  onConfirmArchive: (project: ProjectListItem) => void;
  renameFolderTarget: PortfolioFolder | null;
  onCancelRenameFolder: () => void;
  onConfirmRenameFolder: (folder: PortfolioFolder, name: string) => void;
  deleteFolderTarget: PortfolioFolder | null;
  onCancelDeleteFolder: () => void;
  onConfirmDeleteFolder: (folder: PortfolioFolder) => void;
}) {
  return (
    <>
      <ProjectArchiveDialog
        name={archiveTarget?.name ?? null}
        open={archiveTarget !== null}
        onCancel={onCancelArchive}
        onConfirm={() => {
          if (archiveTarget) onConfirmArchive(archiveTarget);
        }}
      />
      <PortfolioRenameDialog
        folder={renameFolderTarget}
        onCancel={onCancelRenameFolder}
        onConfirm={(name) => {
          if (renameFolderTarget) onConfirmRenameFolder(renameFolderTarget, name);
        }}
      />
      <PortfolioDeleteDialog
        folder={deleteFolderTarget}
        onCancel={onCancelDeleteFolder}
        onConfirm={() => {
          // Проекты папки не удаляются: сервер переносит их в «Без портфеля»
          // одной транзакцией, кэш журнала уже снял с них портфель.
          if (deleteFolderTarget) onConfirmDeleteFolder(deleteFolderTarget);
        }}
      />
    </>
  );
}
