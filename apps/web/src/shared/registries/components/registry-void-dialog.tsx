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

import { useVoidRegistryRow } from '../api/registries-api.js';

interface RegistryVoidDialogProps {
  open: boolean;
  registryId: string;
  rowId: string | null;
  rowTitle: string;
  onClose: () => void;
}

/**
 * Диалог аннулирования строки реестра с обязательной причиной (#636):
 * строка не удаляется из БД (сохраняется история и занятый номер счётчика),
 * а помечается аннулированной с указанием причины и автора.
 */
export function RegistryVoidDialog({
  open,
  registryId,
  rowId,
  rowTitle,
  onClose,
}: RegistryVoidDialogProps) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const voidMutation = useVoidRegistryRow(registryId);

  const handleClose = () => {
    setReason('');
    setError(null);
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rowId) return;
    const trimmed = reason.trim();
    if (!trimmed) {
      setError(ui.registries.voidReasonPlaceholder);
      return;
    }
    setError(null);
    try {
      await voidMutation.mutateAsync({ rowId, body: { reason: trimmed } });
      handleClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : errorMessages.INTERNAL_ERROR);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (!next ? handleClose() : undefined)}>
      <DialogContent className="sm:max-w-md" onInteractOutside={(e) => e.preventDefault()}>
        <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{ui.registries.voidRowTitle}</DialogTitle>
            <DialogDescription>
              {rowTitle ? `${rowTitle} — ` : ''}
              {ui.registries.voidRowHint}
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="registry-void-reason" className="text-xs font-medium text-foreground">
              {ui.registries.voidReasonLabel}
            </label>
            <Textarea
              id="registry-void-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={ui.registries.voidReasonPlaceholder}
              rows={3}
              autoFocus
            />
            {error ? <p className="text-xs text-danger">{error}</p> : null}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={handleClose}>
              <span className="leading-none pt-px">{ui.common.cancel}</span>
            </Button>
            <Button type="submit" variant="destructive" disabled={voidMutation.isPending}>
              <span className="leading-none pt-px">{ui.registries.voidConfirm}</span>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
