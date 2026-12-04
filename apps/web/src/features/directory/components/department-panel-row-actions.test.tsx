// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render as rtlRender, screen, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import type { UserListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { useAuthStore } from '../../../shared/auth-store.js';
import { DepartmentPanel } from './department-panel.js';
import { activeIds, HEAD_ID, node, ORPHAN_ID, users } from './department-panel.test-fixtures.js';

/** «⋯» строки сотрудника в правой панели (#883): только администратору. */

vi.mock('../../../app/shell/use-card-stack.js', () => ({ useOpenCard: () => vi.fn() }));
vi.mock('./move-employee-to-department-dialog.js', () => ({
  MoveEmployeeToDepartmentDialog: ({ employee }: { employee: UserListItem }) => (
    <div data-testid={`row-transfer-${employee.id}`} />
  ),
}));
vi.mock('./remove-from-department-dialog.js', () => ({
  RemoveFromDepartmentDialog: ({
    employee,
    isLeader,
  }: {
    employee: UserListItem;
    isLeader: boolean;
  }) => <div data-testid={`row-remove-${employee.id}`} data-leader={String(isLeader)} />,
}));
vi.mock('./deactivate-employee-dialog.js', () => ({
  DeactivateEmployeeDialog: ({ employee }: { employee: UserListItem }) => (
    <div data-testid={`row-deactivate-${employee.id}`} />
  ),
}));

/** Рендер с изолированным QueryClient (EmployeePresenceAvatar читает presence). */
function render(uiNode: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return rtlRender(<QueryClientProvider client={client}>{uiNode}</QueryClientProvider>);
}

afterEach(cleanup);

beforeEach(() => {
  useAuthStore.setState({
    user: { id: 'me-1', email: 'me@nodus.by', displayName: 'Я', permissions: [] },
  });
});

function rowOf(name: string): HTMLElement {
  return screen.getByText(name).closest('[data-employee-id]') as HTMLElement;
}

function openRowMenu(name: string) {
  const trigger = within(rowOf(name)).getByRole('button', {
    name: ui.employees.employeeActions,
  });
  fireEvent.pointerDown(trigger, { button: 0, pointerType: 'mouse' });
  fireEvent.click(trigger);
}

function mountPanel(canManage: boolean, mainCard = false) {
  render(
    <DepartmentPanel
      mainCard={mainCard}
      node={node}
      users={users}
      activeDepartmentIds={activeIds}
      highlightUserId={null}
      topShift={0}
      onInvite={vi.fn()}
      onEdit={vi.fn()}
      onTransfer={vi.fn()}
      onDelete={vi.fn()}
      canManage={canManage}
    />,
  );
}

describe('DepartmentPanel: действия строки сотрудника (#883)', () => {
  it('без права управления «⋯» в строках нет', () => {
    mountPanel(false);
    expect(screen.queryAllByRole('button', { name: ui.employees.employeeActions })).toHaveLength(0);
  });

  it('администратору «⋯» есть в каждой строке', () => {
    mountPanel(true);
    expect(screen.getAllByRole('button', { name: ui.employees.employeeActions })).toHaveLength(4);
  });

  it('меню строки: перевод, убирание и увольнение открывают свои окна', async () => {
    mountPanel(true);

    openRowMenu('member-active');
    expect(
      await screen.findByRole('menuitem', { name: ui.employees.transferToDepartment }),
    ).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: ui.employees.removeFromDepartment })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: ui.employees.deactivateEmployee })).toBeTruthy();

    fireEvent.click(screen.getByRole('menuitem', { name: ui.employees.transferToDepartment }));
    expect(screen.getByTestId('row-transfer-member-active')).toBeTruthy();

    openRowMenu('member-active');
    fireEvent.click(
      await screen.findByRole('menuitem', { name: ui.employees.removeFromDepartment }),
    );
    expect(screen.getByTestId('row-remove-member-active').dataset.leader).toBe('false');

    openRowMenu('member-active');
    fireEvent.click(await screen.findByRole('menuitem', { name: ui.employees.deactivateEmployee }));
    expect(screen.getByTestId('row-deactivate-member-active')).toBeTruthy();
  });

  it('у руководителя «Убрать» предупреждает о снятии роли', async () => {
    mountPanel(true);

    openRowMenu(HEAD_ID);
    fireEvent.click(
      await screen.findByRole('menuitem', { name: ui.employees.removeFromDepartment }),
    );
    expect(screen.getByTestId(`row-remove-${HEAD_ID}`).dataset.leader).toBe('true');
  });

  it('на главной карточке «Убрать из подразделения» скрыто', async () => {
    mountPanel(true, true);

    openRowMenu(ORPHAN_ID);
    expect(
      await screen.findByRole('menuitem', { name: ui.employees.transferToDepartment }),
    ).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: ui.employees.removeFromDepartment })).toBeNull();
    expect(screen.getByRole('menuitem', { name: ui.employees.deactivateEmployee })).toBeTruthy();
  });

  it('себе «Уволить» не показываем', async () => {
    useAuthStore.setState({
      user: { id: 'member-active', email: 'me@nodus.by', displayName: 'Я', permissions: [] },
    });
    mountPanel(true);

    openRowMenu('member-active');
    expect(
      await screen.findByRole('menuitem', { name: ui.employees.transferToDepartment }),
    ).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: ui.employees.deactivateEmployee })).toBeNull();
  });
});
