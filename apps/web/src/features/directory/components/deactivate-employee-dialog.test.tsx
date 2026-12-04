// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { UserListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { DeactivateEmployeeDialog } from './deactivate-employee-dialog.js';

/** «Уволить» из строки панели (#883): общий с карточкой текст последствий. */

const mutate = vi.hoisted(() => vi.fn());

vi.mock('../api/directory-api.js', () => ({
  useDeactivateUser: () => ({ mutate, isPending: false }),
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

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('DeactivateEmployeeDialog (#883)', () => {
  it('подтверждение увольняет сотрудника', () => {
    render(<DeactivateEmployeeDialog open onOpenChange={vi.fn()} employee={employee} />);

    expect(screen.getByText(ui.employees.deactivateText)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.employees.deactivateConfirm }));

    expect(mutate).toHaveBeenCalledWith(
      undefined,
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    );
  });
});
