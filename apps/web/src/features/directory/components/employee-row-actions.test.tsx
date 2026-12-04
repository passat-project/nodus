// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { UserListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { EmployeeRowActions } from './employee-row-actions.js';

/** «⋯» строки сотрудника (#883): меню действий администратора. */

const user: UserListItem = {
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

function mount(overrides: { isSelf?: boolean; mainCard?: boolean } = {}) {
  const onAction = vi.fn();
  render(
    <EmployeeRowActions
      user={user}
      isSelf={overrides.isSelf ?? false}
      mainCard={overrides.mainCard ?? false}
      onAction={onAction}
    />,
  );
  return onAction;
}

async function openMenu() {
  const trigger = screen.getByRole('button', { name: ui.employees.employeeActions });
  fireEvent.pointerDown(trigger, { button: 0, pointerType: 'mouse' });
  fireEvent.click(trigger);
  return screen.findByRole('menuitem', { name: ui.employees.transferToDepartment });
}

afterEach(cleanup);

describe('EmployeeRowActions (#883)', () => {
  it('меню из трёх действий: перевод, убирание, увольнение', async () => {
    const onAction = mount();
    await openMenu();

    expect(screen.getByRole('menuitem', { name: ui.employees.removeFromDepartment })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: ui.employees.deactivateEmployee })).toBeTruthy();

    fireEvent.click(screen.getByRole('menuitem', { name: ui.employees.transferToDepartment }));
    expect(onAction).toHaveBeenCalledWith('transfer', user);
  });

  it('«Убрать» на главной карточке компании скрыт', async () => {
    mount({ mainCard: true });
    await openMenu();

    expect(screen.queryByRole('menuitem', { name: ui.employees.removeFromDepartment })).toBeNull();
    expect(screen.getByRole('menuitem', { name: ui.employees.deactivateEmployee })).toBeTruthy();
  });

  it('себе «Уволить» не показываем', async () => {
    mount({ isSelf: true });
    await openMenu();

    expect(screen.queryByRole('menuitem', { name: ui.employees.deactivateEmployee })).toBeNull();
    expect(screen.getByRole('menuitem', { name: ui.employees.removeFromDepartment })).toBeTruthy();
  });
});
