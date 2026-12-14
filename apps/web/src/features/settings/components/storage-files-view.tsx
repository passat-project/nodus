import { useMemo, useState } from 'react';
import { Bell, Info, Trash2 } from 'lucide-react';
import { ui, type StorageFileRow, type StorageFilesSort } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@nodus/ui/components/dialog';
import { toast } from 'sonner';

import { formatStorageBytes } from '../../../shared/lib/format.js';
import { BulkIsland, bulkActionClass } from '../../../shared/views/bulk-island.js';
import { DataTable, type DataTableField } from '../../../shared/views/data-table.js';
import { useRowSelection } from '../../../shared/views/use-row-selection.js';
import { useTrashStorageFiles } from '../api/storage.js';
import { StorageFileDetailsDialog } from './storage-notify-dialog.js';

const strings = ui.portalSettings.storage;

/**
 * Таблица активных файлов (разделы «Все файлы» и «Личные чаты», #1238):
 * - официальные письма (`locked === true`) не имеют чекбокса и не удаляются;
 * - клик по строке открывает только метаданные (без скачивания, В1);
 * - при выборе чекбоксами всплывает штатный `BulkIsland` с объёмом к освобождению.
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
}) {
  const trashMutation = useTrashStorageFiles();
  const [confirmIds, setConfirmIds] = useState<string[] | null>(null);
  const [detailsFile, setDetailsFile] = useState<StorageFileRow | null>(null);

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

  const confirmBytes = useMemo(() => {
    if (!confirmIds) return 0;
    return confirmIds.reduce((sum, id) => sum + (rowById.get(id)?.totalBytes ?? 0), 0);
  }, [confirmIds, rowById]);

  const [sortField, sortDir] = serverSort.split(':') as [string, 'asc' | 'desc'];

  async function handleConfirmTrash() {
    if (!confirmIds || confirmIds.length === 0) return;
    try {
      const res = await trashMutation.mutateAsync(confirmIds);
      for (const id of confirmIds) selection.deselect(id);
      toast.success(
        `${strings.toasts.trashed}: ${res.affectedCount} (${formatStorageBytes(res.freedBytes)})`,
      );
      setConfirmIds(null);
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
          {
            id: 'notify',
            icon: <Bell className="size-4" strokeWidth={1.75} />,
            label: strings.actions.notifyUser,
            onSelect: () =>
              onNotifyUser({ userId: row.owner.id, displayName: row.owner.displayName }),
          },
          ...(row.locked
            ? []
            : [
                {
                  id: 'trash',
                  icon: <Trash2 className="size-4" strokeWidth={1.75} />,
                  label: strings.actions.moveToTrash,
                  danger: true,
                  separatorBefore: true,
                  onSelect: () => setConfirmIds([row.id]),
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
          {strings.actions.freedEstimate} {strings.actions.freedUpTo}{' '}
          {formatStorageBytes(selectedBytes)}
        </span>
        <button
          type="button"
          className={bulkActionClass}
          onClick={() => setConfirmIds([...selection.selected])}
        >
          <Trash2 className="size-4" strokeWidth={1.75} />
          {strings.actions.moveToTrash}
        </button>
      </BulkIsland>

      <StorageFileDetailsDialog
        file={detailsFile}
        onClose={() => setDetailsFile(null)}
        onMoveToTrash={(file) => setConfirmIds([file.id])}
      />

      {confirmIds ? (
        <Dialog open onOpenChange={(open) => !open && setConfirmIds(null)}>
          <DialogContent className="max-w-md" aria-describedby={undefined}>
            <DialogTitle>{strings.dialogs.trashTitle}</DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground">
              {strings.dialogs.trashDesc}
            </DialogDescription>
            <div className="rounded-lg bg-muted/40 px-3 py-2 font-mono text-sm text-foreground tabular-nums">
              {strings.actions.selectedPrefix}: {confirmIds.length} ·{' '}
              {strings.actions.freedEstimate} {strings.actions.freedUpTo}{' '}
              {formatStorageBytes(confirmBytes)}
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <Button
                variant="ghost"
                onClick={() => setConfirmIds(null)}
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
