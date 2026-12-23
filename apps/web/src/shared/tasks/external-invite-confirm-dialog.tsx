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
 * Единое окно подтверждения привлечения внешних сотрудников в задачу закрытого проекта (#1794):
 * используется во всех точках входа — при создании задачи, смене ответственного,
 * добавлении соисполнителей/наблюдателей и переносе задачи в закрытый проект.
 * Монтируется поверх родительского окна (вне поповеров и без растягивания форм).
 */
export function ExternalInviteConfirmDialog({
  open,
  names,
  projectName,
  confirmLabel = ui.tasks.externalInviteConfirm,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  names: readonly string[];
  projectName: string;
  confirmLabel?: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const many = names.length > 1;
  const title = many ? ui.tasks.externalInviteTitleMany : ui.tasks.externalInviteTitle;
  const body = many
    ? ui.tasks.externalInviteBodyMany
        .replace('{names}', names.join(', '))
        .replace('{project}', projectName)
    : ui.tasks.externalInviteBody
        .replace('{name}', names[0] ?? '')
        .replace('{project}', projectName);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onCancel()}>
      <DialogContent
        className="max-w-md gap-0 p-0 sm:max-w-md"
        aria-describedby={undefined}
        showCloseButton={false}
      >
        <DialogHeader className="px-5 pt-4 pb-0">
          <DialogTitle className="text-base font-semibold">{title}</DialogTitle>
        </DialogHeader>
        <p className="px-5 py-4 text-sm text-muted-foreground">{body}</p>
        <DialogFooter className="flex-row items-center justify-end gap-2 px-5 pt-1 pb-4">
          <Button type="button" variant="ghost" onClick={onCancel}>
            {ui.common.cancel}
          </Button>
          <Button type="button" onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
