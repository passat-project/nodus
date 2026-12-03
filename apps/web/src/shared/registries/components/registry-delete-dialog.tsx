import { useState } from 'react';
import { errorMessages, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';

import { useDeleteRegistryRow } from '../api/registries-api.js';

interface RegistryDeleteDialogProps {
  open: boolean;
  registryId: string;
  rowId: string | null;
  rowTitle: string;
  onClose: () => void;
}

/**
 * Диалог подтверждения удаления строки реестра (#636):
 * предупреждает о необратимости удаления и сохранении счётчика номеров.
 */
export function RegistryDeleteDialog({
  open,
  registryId,
  rowId,
  rowTitle,
  onClose,
}: RegistryDeleteDialogProps) {
  const [error, setError] = useState<string | null>(null);
  const deleteRow = useDeleteRegistryRow(registryId);

  const handleClose = () => {
    setError(null);
    onClose();
  };

  const handleConfirm = async () => {
    if (!rowId) return;
    setError(null);
    try {
      await deleteRow.mutateAsync(rowId);
      handleClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : errorMessages.INTERNAL_ERROR);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (!next ? handleClose() : undefined)}>
      <DialogContent className="sm:max-w-md" onInteractOutside={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{ui.registries.deleteRowTitle}</DialogTitle>
          <DialogDescription>
            {rowTitle ? `«${rowTitle}». ` : ''}
            {ui.registries.deleteRowHint}
          </DialogDescription>
        </DialogHeader>
        {error ? <p className="text-xs text-danger">{error}</p> : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={handleClose}>
            <span className="leading-none pt-px">{ui.common.cancel}</span>
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={deleteRow.isPending}
            onClick={() => void handleConfirm()}
          >
            <span className="leading-none pt-px">{ui.registries.deleteConfirm}</span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
