// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { UserListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { RemoveFromDepartmentDialog } from './remove-from-department-dialog.js';

/** «Убрать из подразделения» из строки панели (#883). */

const mutate = vi.hoisted(() => vi.fn());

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

function mount(isLeader: boolean) {
  render(
    <RemoveFromDepartmentDialog
      open
      onOpenChange={vi.fn()}
      employee={employee}
      isLeader={isLeader}
    />,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('RemoveFromDepartmentDialog (#883)', () => {
  it('обычный член: без подразделения; текст про главную карточку', () => {
    mount(false);
    expect(screen.getByText(ui.employees.removeFromDepartmentText)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: ui.employees.removeFromDepartmentConfirm }));
    expect(mutate).toHaveBeenCalledWith(
      { userId: 'user-1', departmentId: null },
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    );
  });

  it('руководитель/зам: предупреждение о снятии роли', () => {
    mount(true);
    expect(screen.getByText(ui.employees.removeFromDepartmentLeaderText)).toBeTruthy();
  });
});
