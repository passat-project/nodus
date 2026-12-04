import { useEffect, useMemo, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import type { UserListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '@nodus/ui/components/dialog';

import { useDepartmentsList } from '../../../shared/api/departments-list.js';
import { useTransferEmployee } from '../api/department-actions-api.js';
import { ReferenceCombobox } from './reference-combobox.js';

/**
 * Перевод сотрудника в другое подразделение из строки панели (#883): выбор
 * целевого управленческого подразделения, текущее и архивные исключены.
 * Если сотрудник руководит подразделением или он там заместитель — до
 * сохранения предупреждаем: сервер снимет роль старого узла (#946), и узел
 * останется без него. Новых эндпоинтов нет — тот же PATCH карточки, что у
 * перевода из меню подразделения (#881).
 */
export function MoveEmployeeToDepartmentDialog({
  open,
  onOpenChange,
  employee,
  currentDepartmentId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  employee: UserListItem;
  /** Текущее подразделение строки — переводить в него некуда. */
  currentDepartmentId: string;
}) {
  const departments = useDepartmentsList();
  const transfer = useTransferEmployee();
  const [targetId, setTargetId] = useState<string | null>(null);

  useEffect(() => {
    if (open) setTargetId(null);
  }, [open, employee.id]);

  const options = useMemo(
    () =>
      departments
        .filter((department) => department.isActive && department.id !== currentDepartmentId)
        .map((department) => ({ id: department.id, label: department.name })),
    [departments, currentDepartmentId],
  );
  // Роль руководителя/зама живёт в своём узле: перевод её снимет. Показываем
  // предупреждение заранее — как в окне перевода из меню подразделения.
  const leadsAnywhere = useMemo(
    () =>
      departments.some(
        (department) =>
          department.headId === employee.id || department.deputyIds.includes(employee.id),
      ),
    [departments, employee.id],
  );

  function submit() {
    if (!targetId || transfer.isPending) return;
    transfer.mutate(
      { userId: employee.id, departmentId: targetId },
      { onSuccess: () => onOpenChange(false) },
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-full bg-card sm:max-w-md" showCloseButton={false}>
        <DialogTitle className="text-lg leading-tight font-semibold text-foreground">
          {ui.employees.transferToDepartmentTitle}
        </DialogTitle>
        <p
          className="-mt-2 min-w-0 truncate text-sm font-medium text-foreground"
          title={employee.displayName}
        >
          {employee.displayName}
        </p>
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">
            {ui.employees.department}
          </span>
          <ReferenceCombobox
            value={targetId}
            onChange={setTargetId}
            options={options}
            ariaLabel={ui.employees.department}
            placeholder={ui.employees.departmentSearchPlaceholder}
            allowClear={false}
          />
        </div>
        {leadsAnywhere ? (
          <p className="flex items-start gap-1.5 text-xs text-warning">
            <TriangleAlert className="mt-px size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
            {ui.employees.transferToDepartmentLeaderHint}
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {ui.common.cancel}
          </Button>
          <Button disabled={!targetId || transfer.isPending} onClick={submit}>
            {ui.employees.transferEmployeeSubmit}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
