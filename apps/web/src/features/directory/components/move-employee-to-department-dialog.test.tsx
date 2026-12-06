// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { UserListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { MoveEmployeeToDepartmentDialog } from './move-employee-to-department-dialog.js';

/** Перевод в другое подразделение из строки панели (#883). */

const mutate = vi.hoisted(() => vi.fn());

const departments = [
  { id: 'dep-1', name: 'BIM-отдел', depth: 0, isActive: true, headId: null, deputyIds: [] },
  {
    id: 'dep-2',
    name: 'Административное',
    depth: 0,
    isActive: true,
    headId: 'user-1',
    deputyIds: [],
  },
  { id: 'dep-3', name: 'Архивное', depth: 0, isActive: false, headId: null, deputyIds: [] },
  { id: 'dep-4', name: 'Проектное', depth: 0, isActive: true, headId: null, deputyIds: [] },
];

vi.mock('../../../shared/api/departments-list.js', () => ({
  useDepartmentsList: () => departments,
}));
vi.mock('../api/department-actions-api.js', () => ({
  useTransferEmployee: () => ({ mutate, isPending: false }),
}));

const employee: UserListItem = {
  id: 'user-1',
  displayName: 'Иванов Иван',
  status: 'active',
  avatarUrl: null,
  positionName: 'Инженер',
  departmentName: 'BIM-отдел',
  email: 'user@test.local',
  managerId: null,
  departmentId: 'dep-1',
  positionId: null,
};

function mount() {
  const onOpenChange = vi.fn();
  render(
    <MoveEmployeeToDepartmentDialog
      open
      onOpenChange={onOpenChange}
      employee={employee}
      currentDepartmentId="dep-1"
    />,
  );
  return onOpenChange;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('MoveEmployeeToDepartmentDialog (#883)', () => {
  it('текущее и архивные подразделения не предлагаются; выбор переводит', async () => {
    mount();

    const submit = screen.getByRole('button', {
      name: ui.employees.transferEmployeeSubmit,
    }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);

    fireEvent.click(screen.getByRole('combobox', { name: ui.employees.department }));
    expect(screen.queryByRole('option', { name: /BIM-отдел/ })).toBeNull();
    expect(screen.queryByRole('option', { name: /Архивное/ })).toBeNull();

    fireEvent.click(screen.getByRole('option', { name: /Проектное/ }));
    fireEvent.click(submit);

    expect(mutate).toHaveBeenCalledWith(
      { userId: 'user-1', departmentId: 'dep-4' },
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    );
  });

  it('руководителю/заму другого подразделения — предупреждение о снятии роли', () => {
    mount();
    expect(screen.getByText(ui.employees.transferToDepartmentLeaderHint)).toBeTruthy();
  });
});
