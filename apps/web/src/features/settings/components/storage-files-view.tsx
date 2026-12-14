import { useMemo, useState } from 'react';
import { Bell, Info, Trash2 } from 'lucide-react';
import { ui, type StorageFileRow, type StorageFilesSort } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@nodus/ui/components/dialog';
import { toast } from 'sonner';

import { formatStorageBytes, plural } from '../../../shared/lib/format.js';
import { BulkIsland, bulkActionClass } from '../../../shared/views/bulk-island.js';
import { DataTable, type DataTableField } from '../../../shared/views/data-table.js';
import { useRowSelection } from '../../../shared/views/use-row-selection.js';
import { useTrashStorageFiles } from '../api/storage.js';
import { StorageFileDetailsDialog } from './storage-file-details-dialog.js';

const strings = ui.portalSettings.storage;

interface TrashConfirmState {
  ids: string[];
  includeAllCopies: boolean;
  bytes: number;
  placesCount: number;
}

/**
 * Таблица активных физических файлов (разделы «Все файлы» и «Личные чаты», #1238, #1504):
 * - одна строка = один физический файл на диске SILO;
 * - официальные письма (`locked === true`) не имеют чекбокса и не удаляются;
 * - клик по строке открывает просторное окно «Сведения о файле» со списком всех мест загрузки;
 * - массовое удаление из таблицы убирает все привязки выбранных файлов (`includeAllCopies: true`),
 *   чтобы очистка корзины гарантированно освобождала указанный объём на диске.
 */
export function StorageFilesView({
  viewKey,
  columns,
  rows,
  isLoading,
  isError,
  onRetry,
  hasNextPage,
  isFetchingNextPage,
  onLoadMore,
  emptyTitle,
  serverSort,
  onServerSortCycle,
  onNotifyUser,
  externalDetailsFile,
  onClearExternalDetailsFile,
}: {
  viewKey: string;
  columns: DataTableField<StorageFileRow>[];
  rows: StorageFileRow[];
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  onLoadMore: () => void;
  emptyTitle: string;
  serverSort: StorageFilesSort;
  onServerSortCycle: (fieldId: string) => void;
  onNotifyUser: (target: { userId: string; displayName: string }) => void;
  externalDetailsFile?: StorageFileRow | null;
  onClearExternalDetailsFile?: () => void;
}) {
  const trashMutation = useTrashStorageFiles();
  const [confirmState, setConfirmState] = useState<TrashConfirmState | null>(null);
  const [detailsFile, setDetailsFile] = useState<StorageFileRow | null>(null);

  const activeDetailsFile = detailsFile ?? externalDetailsFile ?? null;
  const closeDetails = () => {
    setDetailsFile(null);
    onClearExternalDetailsFile?.();
  };

  const selectableKeys = useMemo(
    () => rows.filter((row) => !row.locked).map((row) => row.id),
    [rows],
  );
  const selection = useRowSelection(selectableKeys);
  const rowById = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);

  const selectedBytes = useMemo(() => {
    let total = 0;
    for (const id of selection.selected) {
      total += rowById.get(id)?.totalBytes ?? 0;
    }
    return total;
  }, [selection.selected, rowById]);

  const [sortField, sortDir] = serverSort.split(':') as [string, 'asc' | 'desc'];

  function openGroupTrashConfirm(ids: string[]) {
    let bytes = 0;
    let placesCount = 0;
    for (const id of ids) {
      const row = rowById.get(id);
      if (row) {
        bytes += row.totalBytes;
        placesCount += row.copyCount;
      }
    }
    setConfirmState({ ids, includeAllCopies: true, bytes, placesCount });
  }

  async function handleConfirmTrash() {
    if (!confirmState || confirmState.ids.length === 0) return;
    try {
      const res = await trashMutation.mutateAsync({
        ids: confirmState.ids,
        includeAllCopies: confirmState.includeAllCopies,
      });
      for (const id of confirmState.ids) selection.deselect(id);
      toast.success(
        `${strings.toasts.trashed}: ${res.affectedCount} (${formatStorageBytes(res.freedBytes)})`,
      );
      setConfirmState(null);
    } catch {
      toast.error(strings.toasts.actionError);
    }
  }

  return (
    <div className="relative min-h-0 flex-1">
      <DataTable
        viewKey={viewKey}
        defs={columns}
        rows={rows}
        rowKey={(row) => row.id}
        selectable
        isRowSelectable={(row) => !row.locked}
        selection={selection}
        isLoading={isLoading}
        isError={isError}
        onRetry={onRetry}
        hasNextPage={hasNextPage}
        isFetchingNextPage={isFetchingNextPage}
        onLoadMore={onLoadMore}
        label={strings.sections.files}
        emptyTitle={emptyTitle}
        onOpenRow={(row) => setDetailsFile(row)}
        ext={{
          serverSort: { field: sortField, dir: sortDir },
          onServerSortCycle,
          isServerSortable: (field) =>
            field.id === 'totalBytes' || field.id === 'createdAt' || field.id === 'name',
        }}
        rowMenu={(row) => [
          {
            id: 'details',
            icon: <Info className="size-4" strokeWidth={1.75} />,
            label: strings.actions.fileDetails,
            onSelect: () => setDetailsFile(row),
          },
          ...(row.owners.length === 1
            ? [
                {
                  id: 'notify',
                  icon: <Bell className="size-4" strokeWidth={1.75} />,
                  label: strings.actions.notifyUser,
                  onSelect: () =>
                    onNotifyUser({ userId: row.owner.id, displayName: row.owner.displayName }),
                },
              ]
            : []),
          ...(row.locked
            ? []
            : [
                {
                  id: 'trash',
                  icon: <Trash2 className="size-4" strokeWidth={1.75} />,
                  label:
                    row.copyCount > 1
                      ? strings.actions.moveAllToTrash
                      : strings.actions.moveToTrash,
                  danger: true,
                  separatorBefore: true,
                  onSelect: () =>
                    setConfirmState({
                      ids: [row.id],
                      includeAllCopies: true,
                      bytes: row.totalBytes,
                      placesCount: row.copyCount,
                    }),
                },
              ]),
        ]}
      />

      <BulkIsland
        visible={selection.selected.size > 0}
        count={selection.selected.size}
        ariaLabel={strings.sections.files}
        pending={trashMutation.isPending}
        onClear={selection.clear}
      >
        <span className="px-2 font-mono text-label-sm text-muted-foreground tabular-nums">
          {strings.actions.freedEstimate} {formatStorageBytes(selectedBytes)}
        </span>
        <button
          type="button"
          className={bulkActionClass}
          onClick={() => openGroupTrashConfirm([...selection.selected])}
        >
          <Trash2 className="size-4" strokeWidth={1.75} />
          {strings.actions.moveToTrash}
        </button>
      </BulkIsland>

      <StorageFileDetailsDialog
        file={activeDetailsFile}
        onClose={closeDetails}
        onMoveAllToTrash={(file) =>
          setConfirmState({
            ids: [file.id],
            includeAllCopies: true,
            bytes: file.totalBytes,
            placesCount: file.copyCount,
          })
        }
        onMoveSingleCopyToTrash={(usage) =>
          setConfirmState({
            ids: [usage.id],
            includeAllCopies: false,
            bytes: 0,
            placesCount: 1,
          })
        }
        onNotifyUser={onNotifyUser}
      />

      {confirmState ? (
        <Dialog open onOpenChange={(open) => !open && setConfirmState(null)}>
          <DialogContent className="sm:max-w-md" aria-describedby={undefined}>
            <DialogTitle>{strings.dialogs.trashTitle}</DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground">
              {confirmState.includeAllCopies
                ? strings.dialogs.trashDesc
                : strings.dialogs.trashSingleCopyDesc}
            </DialogDescription>
            <div className="rounded-lg bg-muted/40 px-3 py-2 font-mono text-sm text-foreground tabular-nums">
              {confirmState.includeAllCopies ? (
                <>
                  {strings.actions.selectedPrefix}: {confirmState.ids.length}
                  {confirmState.placesCount > confirmState.ids.length
                    ? ` (${confirmState.placesCount} ${plural(confirmState.placesCount, strings.badges.placesWord)})`
                    : ''}{' '}
                  · {strings.actions.freedEstimate} {formatStorageBytes(confirmState.bytes)}
                </>
              ) : (
                <>
                  {strings.actions.selectedPrefix}: 1 · {strings.actions.freedEstimate}{' '}
                  {formatStorageBytes(0)}
                </>
              )}
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <Button
                variant="ghost"
                onClick={() => setConfirmState(null)}
                disabled={trashMutation.isPending}
              >
                {ui.common.cancel}
              </Button>
              <Button
                variant="destructive"
                onClick={() => void handleConfirmTrash()}
                disabled={trashMutation.isPending}
              >
                {strings.actions.moveToTrash}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}
