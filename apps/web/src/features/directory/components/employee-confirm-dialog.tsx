import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '@nodus/ui/components/dialog';

/**
 * Подтверждение действия с сотрудником из строки панели (#883): адресное
 * (имя видно до подтверждения), без крестика — отмена только намеренная
 * кнопкой или Esc. Тот же канон окна, что у подтверждений карточки профиля
 * (#923): заголовок, имя, объяснение последствий, «Отмена» + действие.
 */
export function EmployeeConfirmDialog({
  open,
  onOpenChange,
  title,
  employeeName,
  text,
  confirmLabel,
  destructive = false,
  pending = false,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  employeeName: string;
  text: string;
  confirmLabel: string;
  /** Увольнение — destructive; убирание из подразделения — обычная кнопка. */
  destructive?: boolean;
  pending?: boolean;
  onConfirm: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-full bg-card sm:max-w-md" showCloseButton={false}>
        <DialogTitle className="text-lg leading-tight font-semibold text-foreground">
          {title}
        </DialogTitle>
        <p
          className="-mt-2 min-w-0 truncate text-sm font-medium text-foreground"
          title={employeeName}
        >
          {employeeName}
        </p>
        <p className="text-sm text-muted-foreground">{text}</p>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {ui.common.cancel}
          </Button>
          <Button
            variant={destructive ? 'destructive' : 'default'}
            disabled={pending}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
