import { useEffect, useMemo, useRef, useState } from 'react';
import { RotateCcw, Trash2 } from 'lucide-react';
import { ui, type StorageTrashRow } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@nodus/ui/components/dialog';
import { toast } from 'sonner';

import { formatStorageBytes } from '../../../shared/lib/format.js';
import { BulkIsland, bulkActionClass } from '../../../shared/views/bulk-island.js';
import { DataTable } from '../../../shared/views/data-table.js';
import { useRowSelection } from '../../../shared/views/use-row-selection.js';
import {
  useEmptyStorageTrash,
  usePurgeStorageFiles,
  useRestoreStorageFiles,
} from '../api/storage.js';
import { buildStorageTrashColumns } from './storage-trash-columns.js';

const strings = ui.portalSettings.storage;
export const STORAGE_TRASH_VIEW_KEY = 'settings.storage.trash';
export { buildStorageTrashColumns };

/**
 * Раздел «Корзина (30 дней)» (#1238): восстановление файлов, точечное
 * физическое удаление и полная очистка корзины с немедленным освобождением SSD.
 */
export function StorageTrashView({
  rows,
  totalBytes,
  filterResetKey,
  isLoading,
  isError,
  onRetry,
  hasNextPage,
  isFetchingNextPage,
  onLoadMore,
  emptyDialogOpen,
  onCloseEmptyDialog,
}: {
  rows: StorageTrashRow[];
  totalBytes: number;
  /** Ключ активных фильтров/поиска корзины: при изменении сбрасывает выделение (#1709). */
  filterResetKey?: string;
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  onLoadMore: () => void;
  emptyDialogOpen: boolean;
  onCloseEmptyDialog: () => void;
}) {
  const restoreMutation = useRestoreStorageFiles();
  const purgeMutation = usePurgeStorageFiles();
  const emptyMutation = useEmptyStorageTrash();
  const [purgeIds, setPurgeIds] = useState<string[] | null>(null);

  const columns = useMemo(() => buildStorageTrashColumns(), []);
  const rowKeys = useMemo(() => rows.map((r) => r.id), [rows]);
  const selection = useRowSelection(rowKeys);
  const { clear: clearSelection } = selection;
  const rowById = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);

  // Сбрасываем выделение при смене фильтров/поиска, чтобы исключить необратимое удаление скрытых строк (#1709).
  const prevFilterKeyRef = useRef(filterResetKey);
  useEffect(() => {
    if (prevFilterKeyRef.current !== filterResetKey) {
      prevFilterKeyRef.current = filterResetKey;
      clearSelection();
    }
  }, [filterResetKey, clearSelection]);

  const visibleSelectedIds = useMemo(
    () => [...selection.selected].filter((id) => rowById.has(id)),
    [selection.selected, rowById],
  );

  const selectedBytes = useMemo(() => {
    let sum = 0;
    for (const id of visibleSelectedIds) sum += rowById.get(id)?.totalBytes ?? 0;
    return sum;
  }, [visibleSelectedIds, rowById]);

  const purgeBytes = useMemo(() => {
    if (!purgeIds) return 0;
    return purgeIds.reduce((sum, id) => sum + (rowById.get(id)?.totalBytes ?? 0), 0);
  }, [purgeIds, rowById]);

  async function handleRestore(ids: string[]) {
    try {
      const res = await restoreMutation.mutateAsync({ ids, includeAllCopies: true });
      for (const id of ids) selection.deselect(id);
      toast.success(`${strings.toasts.restored}: ${res.affectedCount}`);
    } catch {
      toast.error(strings.toasts.actionError);
    }
  }

  async function handleConfirmPurge() {
    if (!purgeIds || purgeIds.length === 0) return;
    try {
      const res = await purgeMutation.mutateAsync({ ids: purgeIds, includeAllCopies: true });
      for (const id of purgeIds) selection.deselect(id);
      toast.success(
        `${strings.toasts.purged}: ${res.affectedCount} (${formatStorageBytes(res.freedBytes)})`,
      );
      setPurgeIds(null);
    } catch {
      toast.error(strings.toasts.actionError);
    }
  }

  async function handleConfirmEmpty() {
    try {
      const res = await emptyMutation.mutateAsync();
      selection.clear();
      toast.success(`${strings.toasts.trashEmptied}: ${formatStorageBytes(res.freedBytes)}`);
      onCloseEmptyDialog();
    } catch {
      toast.error(strings.toasts.actionError);
    }
  }

  const busy = restoreMutation.isPending || purgeMutation.isPending || emptyMutation.isPending;

  return (
    <div className="relative min-h-0 flex-1">
      <DataTable
        viewKey={STORAGE_TRASH_VIEW_KEY}
        defs={columns}
        rows={rows}
        rowKey={(row) => row.id}
        selectable
        selection={selection}
        isLoading={isLoading}
        isError={isError}
        onRetry={onRetry}
        hasNextPage={hasNextPage}
        isFetchingNextPage={isFetchingNextPage}
        onLoadMore={onLoadMore}
        label={strings.sections.trash}
        emptyTitle={strings.empty.trash}
        onOpenRow={(row) => selection.toggle(row.id)}
        rowMenu={(row) => [
          {
            id: 'restore',
            icon: <RotateCcw className="size-4" strokeWidth={1.75} />,
            label: strings.actions.restore,
            onSelect: () => void handleRestore([row.id]),
          },
          {
            id: 'purge',
            icon: <Trash2 className="size-4" strokeWidth={1.75} />,
            label: strings.actions.purgeForever,
            danger: true,
            separatorBefore: true,
            onSelect: () => setPurgeIds([row.id]),
          },
        ]}
      />

      <BulkIsland
        visible={visibleSelectedIds.length > 0}
        count={visibleSelectedIds.length}
        ariaLabel={strings.sections.trash}
        pending={busy}
        onClear={clearSelection}
      >
        <span className="px-2 font-mono text-label-sm text-muted-foreground tabular-nums">
          {formatStorageBytes(selectedBytes)}
        </span>
        <button
          type="button"
          className={bulkActionClass}
          onClick={() => visibleSelectedIds.length > 0 && void handleRestore(visibleSelectedIds)}
        >
          <RotateCcw className="size-4" strokeWidth={1.75} />
          {strings.actions.restore}
        </button>
        <button
          type="button"
          className={`${bulkActionClass} text-danger hover:text-danger`}
          onClick={() => visibleSelectedIds.length > 0 && setPurgeIds(visibleSelectedIds)}
        >
          <Trash2 className="size-4" strokeWidth={1.75} />
          {strings.actions.purgeForever}
        </button>
      </BulkIsland>

      {purgeIds ? (
        <Dialog open onOpenChange={(open) => !open && setPurgeIds(null)}>
          <DialogContent className="sm:max-w-md" aria-describedby={undefined}>
            <DialogTitle>{strings.dialogs.purgeTitle}</DialogTitle>
            <DialogDescription className="space-y-1.5 text-sm text-muted-foreground">
              <span className="block">{strings.dialogs.purgeDesc}</span>
              <span className="block text-xs">{strings.dialogs.sharedDedupNote}</span>
            </DialogDescription>
            <div className="rounded-lg bg-muted/40 px-3 py-2 font-mono text-sm text-foreground tabular-nums">
              {strings.actions.selectedPrefix}: {purgeIds.length} · {strings.actions.freedEstimate}{' '}
              {strings.actions.freedUpTo} {formatStorageBytes(purgeBytes)}
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <Button variant="ghost" onClick={() => setPurgeIds(null)} disabled={busy}>
                {ui.common.cancel}
              </Button>
              <Button
                variant="destructive"
                onClick={() => void handleConfirmPurge()}
                disabled={busy}
              >
                {strings.actions.purgeForever}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      ) : null}

      {emptyDialogOpen ? (
        <Dialog open onOpenChange={(open) => !open && onCloseEmptyDialog()}>
          <DialogContent className="sm:max-w-md" aria-describedby={undefined}>
            <DialogTitle>{strings.dialogs.emptyTrashTitle}</DialogTitle>
            <DialogDescription className="space-y-1.5 text-sm text-muted-foreground">
              <span className="block">{strings.dialogs.emptyTrashDesc}</span>
              <span className="block text-xs">{strings.dialogs.sharedDedupNote}</span>
            </DialogDescription>
            <div className="rounded-lg bg-muted/40 px-3 py-2 font-mono text-sm text-foreground tabular-nums">
              {strings.actions.freedEstimate} {strings.actions.freedUpTo}{' '}
              {formatStorageBytes(totalBytes)}
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <Button variant="ghost" onClick={onCloseEmptyDialog} disabled={busy}>
                {ui.common.cancel}
              </Button>
              <Button
                variant="destructive"
                onClick={() => void handleConfirmEmpty()}
                disabled={busy}
              >
                {strings.toolbar.emptyTrash}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}
