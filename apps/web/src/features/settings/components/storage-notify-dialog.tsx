import { useState } from 'react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@nodus/ui/components/dialog';
import { Textarea } from '@nodus/ui/components/textarea';

const strings = ui.portalSettings.storage;

/**
 * Компактное окно отправки мягкого уведомления сотруднику о большом объёме вложений (#1238).
 * Канон кнопок: футер `size="default"`, «Отмена» `variant="ghost"`, primary — действие.
 */
export function StorageNotifyUserDialog({
  target,
  pending,
  onClose,
  onSend,
}: {
  target: { userId: string; displayName: string } | null;
  pending: boolean;
  onClose: () => void;
  onSend: (userId: string, note?: string) => void;
}) {
  const [note, setNote] = useState('');
  if (!target) return null;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md" onInteractOutside={(e) => e.preventDefault()}>
        <DialogTitle>{strings.dialogs.notifyTitle}</DialogTitle>
        <DialogDescription className="text-sm text-muted-foreground">
          {target.displayName} — {strings.dialogs.notifyDesc}
        </DialogDescription>
        <div className="space-y-1.5">
          <label
            className="text-xs font-medium text-muted-foreground"
            htmlFor="storage-notify-note"
          >
            {strings.dialogs.notifyNoteLabel}
          </label>
          <Textarea
            id="storage-notify-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={300}
            rows={3}
            placeholder={strings.dialogs.notifyNotePlaceholder}
          />
        </div>
        <div className="flex items-center justify-end gap-2 pt-2">
          <Button variant="ghost" onClick={onClose} disabled={pending}>
            {ui.common.cancel}
          </Button>
          <Button
            onClick={() => {
              onSend(target.userId, note.trim() || undefined);
              setNote('');
            }}
            disabled={pending}
          >
            {strings.dialogs.notifySend}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
