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
import { Textarea } from '@nodus/ui/components/textarea';

import { useAnnulRegistryRow } from '../api/registries-api.js';

/** Минимальная длина причины аннулирования строки (совпадает с контрактом `annulRegistryRowBodySchema`). */
const MIN_REASON_LEN = 3;

interface RegistryAnnulDialogProps {
  open: boolean;
  registryId: string;
  rowId: string | null;
  rowTitle: string;
  onClose: () => void;
}

/**
 * Диалог аннулирования строки реестра с обязательной причиной (#557):
 * строка остаётся в журнале с пометкой «Аннулирована», выданный номер не переиспользуется.
 */
export function RegistryAnnulDialog({
  open,
  registryId,
  rowId,
  rowTitle,
  onClose,
}: RegistryAnnulDialogProps) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const annulRow = useAnnulRegistryRow(registryId);

  const handleClose = () => {
    setReason('');
    setError(null);
    onClose();
  };

  const trimmed = reason.trim();
  const canSubmit = Boolean(rowId) && trimmed.length >= MIN_REASON_LEN && !annulRow.isPending;

  const handleConfirm = async () => {
    if (!rowId || trimmed.length < MIN_REASON_LEN) return;
    setError(null);
    try {
      await annulRow.mutateAsync({ rowId, body: { reason: trimmed } });
      handleClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : errorMessages.INTERNAL_ERROR);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (!next ? handleClose() : undefined)}>
      <DialogContent className="sm:max-w-md" onInteractOutside={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{ui.registries.annulRowTitle}</DialogTitle>
          <DialogDescription>
            {rowTitle ? `«${rowTitle}». ` : ''}
            {ui.registries.annulRowHint}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="reg-annul-reason" className="text-xs font-medium text-foreground">
            {ui.registries.annulReasonLabel}
          </label>
          <Textarea
            id="reg-annul-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={ui.registries.annulReasonPlaceholder}
            rows={3}
            maxLength={500}
          />
        </div>
        {error ? <p className="text-xs text-danger">{error}</p> : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={handleClose}>
            <span className="leading-none pt-px">{ui.common.cancel}</span>
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={!canSubmit}
            onClick={() => void handleConfirm()}
          >
            <span className="leading-none pt-px">{ui.registries.annulConfirm}</span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
