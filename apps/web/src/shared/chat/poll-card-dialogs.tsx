import { ui } from '@nodus/contracts';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';

export { PollVotersDialog } from './poll-voters-dialog.js';

/** Подтверждение досрочного завершения опроса (#1121). */
export function PollCloseDialog({
  open,
  onOpenChange,
  onConfirm,
  pending,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
  pending: boolean;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{ui.chat.poll.closeTitle}</DialogTitle>
          <DialogDescription>{ui.chat.poll.closeBody}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="h-8 rounded-lg px-3 text-sm hover:bg-accent"
          >
            {ui.chat.poll.cancel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={pending}
            className="h-8 rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
          >
            {ui.chat.poll.closeAction}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
