import { Archive, RotateCcw } from 'lucide-react';
import { ui, type KbSpaceDetail } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { DialogFooter } from '@nodus/ui/components/dialog';

const t = ui.kb;

/**
 * Блок inline-подтверждения архивации и футер диалога `KbSpaceDialog` (#1917).
 * Вынесены для соблюдения I5 (≤ 300 строк).
 */
export function KbSpaceDialogFooter({
  space,
  confirmArchive,
  archiving,
  saving,
  canSave,
  onConfirmArchiveChange,
  onArchive,
  onRestore,
  onClose,
}: {
  space: KbSpaceDetail | null;
  confirmArchive: boolean;
  archiving: boolean;
  saving: boolean;
  canSave: boolean;
  onConfirmArchiveChange: (next: boolean) => void;
  onArchive: () => void;
  onRestore: () => void;
  onClose: () => void;
}) {
  if (space && !space.archivedAt && confirmArchive) {
    return (
      <div
        role="alert"
        className="flex shrink-0 flex-col gap-2 rounded-lg border border-warning/40 bg-warning-soft p-3 text-xs text-foreground"
      >
        <div className="font-semibold">{t.archiveSpaceConfirmTitle}</div>
        <p className="text-muted-foreground">{t.archiveSpaceConfirmBody}</p>
        <div className="flex items-center justify-end gap-2 pt-1">
          <Button
            type="button"
            variant="ghost"
            disabled={archiving}
            onClick={() => onConfirmArchiveChange(false)}
          >
            {ui.common.cancel}
          </Button>
          <Button type="button" variant="destructive" disabled={archiving} onClick={onArchive}>
            <Archive className="mr-1.5 size-4" />
            {t.archiveSpaceConfirmAction}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <DialogFooter className="flex shrink-0 flex-col-reverse items-stretch gap-2 pt-1 sm:flex-row sm:items-center sm:justify-between">
      {space ? (
        <Button
          type="button"
          variant="ghost"
          disabled={archiving}
          onClick={() => (space.archivedAt ? onRestore() : onConfirmArchiveChange(true))}
        >
          {space.archivedAt ? (
            <>
              <RotateCcw className="mr-1.5 size-4" />
              {t.restoreSpace}
            </>
          ) : (
            <>
              <Archive className="mr-1.5 size-4" />
              {t.archiveSpace}
            </>
          )}
        </Button>
      ) : (
        <span className="hidden sm:inline" />
      )}

      <Button type="button" variant="ghost" className="sm:ml-auto" onClick={onClose}>
        {ui.common.cancel}
      </Button>
      {!space?.archivedAt ? (
        <Button type="submit" disabled={saving || !canSave}>
          {ui.common.save}
        </Button>
      ) : null}
    </DialogFooter>
  );
}
