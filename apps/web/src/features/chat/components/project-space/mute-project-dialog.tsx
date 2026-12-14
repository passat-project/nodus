import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';

/**
 * Короткое окно подтверждения полного отключения звука по проекту (#1510):
 * предупреждает, что уведомления перестанут приходить по Каналу, Общему чату,
 * Папкам, Задачам и Письмам проекта (кроме срочных сообщений с молнией).
 */
export function MuteProjectDialog({
  projectName,
  open,
  pending,
  onCancel,
  onConfirm,
}: {
  projectName: string;
  open: boolean;
  pending?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => (!next ? onCancel() : undefined)}>
      <DialogContent className="max-w-md" showCloseButton>
        <DialogHeader>
          <DialogTitle>{ui.chat.projectSpace.muteProjectConfirmTitle}</DialogTitle>
          <DialogDescription>
            {ui.chat.projectSpace.muteProjectConfirmDescription.replace('{name}', projectName)}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onCancel} disabled={pending}>
            {ui.common.cancel}
          </Button>
          <Button type="button" variant="default" onClick={onConfirm} disabled={pending}>
            {ui.chat.projectSpace.muteProjectConfirmAction}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
