import type { UserListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { useDeactivateUser } from '../api/directory-api.js';
import { EmployeeConfirmDialog } from './employee-confirm-dialog.js';

/**
 * «Уволить» из строки панели (#883): тот же существующий `deactivate`, что в
 * карточке профиля. Сервер закрывает доступ, отзывает сессии и снимает
 * руководителя/зама во всех подразделениях (#923/#866); текст подтверждения —
 * общий с карточкой, чтобы последствия читались одинаково. Себя уволить нельзя —
 * пункт меню не показывается, сервер дополнительно защищает последнего админа.
 */
export function DeactivateEmployeeDialog({
  open,
  onOpenChange,
  employee,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  employee: UserListItem;
}) {
  const deactivate = useDeactivateUser(employee.id);

  function submit() {
    if (deactivate.isPending) return;
    deactivate.mutate(undefined, { onSuccess: () => onOpenChange(false) });
  }

  return (
    <EmployeeConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={ui.employees.deactivateTitle}
      employeeName={employee.displayName}
      text={ui.employees.deactivateText}
      confirmLabel={ui.employees.deactivateConfirm}
      destructive
      pending={deactivate.isPending}
      onConfirm={submit}
    />
  );
}
