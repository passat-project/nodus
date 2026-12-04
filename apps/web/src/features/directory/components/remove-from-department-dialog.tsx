import type { UserListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { useTransferEmployee } from '../api/department-actions-api.js';
import { EmployeeConfirmDialog } from './employee-confirm-dialog.js';

/**
 * «Убрать из подразделения» из строки панели (#883): `departmentId = null`.
 * Обычный член уходит в «Подчинённые» главной карточки компании; если он
 * руководитель или заместитель этого подразделения — сервер снимает и роль
 * (#923/#946). Текст подтверждения честно называет последствие.
 */
export function RemoveFromDepartmentDialog({
  open,
  onOpenChange,
  employee,
  isLeader,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  employee: UserListItem;
  /** Руководитель или заместитель этого подразделения — роль снимется. */
  isLeader: boolean;
}) {
  const remove = useTransferEmployee({ successMessage: ui.employees.removeFromDepartmentDone });

  function submit() {
    if (remove.isPending) return;
    remove.mutate(
      { userId: employee.id, departmentId: null },
      { onSuccess: () => onOpenChange(false) },
    );
  }

  return (
    <EmployeeConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={ui.employees.removeFromDepartmentTitle}
      employeeName={employee.displayName}
      text={
        isLeader
          ? ui.employees.removeFromDepartmentLeaderText
          : ui.employees.removeFromDepartmentText
      }
      confirmLabel={ui.employees.removeFromDepartmentConfirm}
      pending={remove.isPending}
      onConfirm={submit}
    />
  );
}
