import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';

/**
 * Штатный компактный диалог подтверждения потери несохранённого черновика
 * (карточка задачи, редактор результата): «Остаться» возвращает к правке,
 * подтверждение закрывает редактор/карточку без сохранения.
 */
export function UnsavedDraftDialog({
  open,
  title = ui.tasks.unsavedDraftTitle,
  body = ui.tasks.unsavedDraftBody,
  stayLabel = ui.tasks.unsavedDraftStay,
  discardLabel = ui.tasks.unsavedDraftDiscard,
  onStay,
  onDiscard,
}: {
  open: boolean;
  title?: string;
  body?: string;
  stayLabel?: string;
  discardLabel?: string;
  onStay: () => void;
  onDiscard: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onStay()}>
      <DialogContent
        className="sm:max-w-sm"
        aria-describedby={undefined}
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">{body}</p>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onStay}>
            {stayLabel}
          </Button>
          <Button type="button" onClick={onDiscard}>
            {discardLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
