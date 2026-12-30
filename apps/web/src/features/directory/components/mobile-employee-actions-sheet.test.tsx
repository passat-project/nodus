// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type UserCard } from '@nodus/contracts';

import { MobileEmployeeActionsSheet } from './mobile-employee-actions-sheet.js';

function makeCard(status: UserCard['status']): UserCard {
  return {
    id: 'u-1',
    fullName: 'Иванов Иван',
    status,
  } as unknown as UserCard;
}

/** Тесты мобильной шторки действий в карточке сотрудника (#1283). */
describe('MobileEmployeeActionsSheet', () => {
  afterEach(cleanup);

  it('вызывает действия для активного сотрудника (редактирование, права, сброс, деактивация)', () => {
    const onOpenChange = vi.fn();
    const onEdit = vi.fn();
    const onGrantAdmin = vi.fn();
    const onResetPassword = vi.fn();
    const onChangeEmail = vi.fn();
    const onDeactivate = vi.fn();

    render(
      <MobileEmployeeActionsSheet
        open
        onOpenChange={onOpenChange}
        card={makeCard('active')}
        isSelf={false}
        hasAdminRole
        isAdmin={false}
        canReset
        canChangeEmail
        pending={false}
        onEdit={onEdit}
        onReissue={vi.fn()}
        onCancelInvitation={vi.fn()}
        onDeactivate={onDeactivate}
        onActivate={vi.fn()}
        onGrantAdmin={onGrantAdmin}
        onRevokeAdmin={vi.fn()}
        onResetPassword={onResetPassword}
        onChangeEmail={onChangeEmail}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: ui.employees.editProfile }));
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);

    fireEvent.click(screen.getByRole('button', { name: ui.employees.grantAdmin }));
    expect(onGrantAdmin).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: ui.employees.changeEmail }));
    expect(onChangeEmail).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: ui.employees.resetLink }));
    expect(onResetPassword).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: ui.employees.deactivateEmployee }));
    expect(onDeactivate).toHaveBeenCalledTimes(1);
  });

  it('поддерживает статусы invited, deactivated, отзыв прав администратора и открытие шторки', () => {
    const onOpenChange = vi.fn();
    const onReissue = vi.fn();
    const onCancelInvitation = vi.fn();
    const onActivate = vi.fn();
    const onRevokeAdmin = vi.fn();

    const { rerender } = render(
      <MobileEmployeeActionsSheet
        open={false}
        onOpenChange={onOpenChange}
        card={makeCard('invited')}
        isSelf={false}
        hasAdminRole={false}
        isAdmin={false}
        canReset={false}
        pending={false}
        onReissue={onReissue}
        onCancelInvitation={onCancelInvitation}
        onDeactivate={vi.fn()}
        onActivate={onActivate}
        onGrantAdmin={vi.fn()}
        onRevokeAdmin={onRevokeAdmin}
        onResetPassword={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: ui.employees.actions }));
    expect(onOpenChange).toHaveBeenCalledWith(true);

    rerender(
      <MobileEmployeeActionsSheet
        open
        onOpenChange={onOpenChange}
        card={makeCard('invited')}
        isSelf={false}
        hasAdminRole={false}
        isAdmin={false}
        canReset={false}
        pending={false}
        onReissue={onReissue}
        onCancelInvitation={onCancelInvitation}
        onDeactivate={vi.fn()}
        onActivate={onActivate}
        onGrantAdmin={vi.fn()}
        onRevokeAdmin={onRevokeAdmin}
        onResetPassword={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: ui.employees.inviteReissue }));
    fireEvent.click(screen.getByRole('button', { name: ui.employees.inviteCancel }));
    expect(onReissue).toHaveBeenCalledTimes(1);
    expect(onCancelInvitation).toHaveBeenCalledTimes(1);

    rerender(
      <MobileEmployeeActionsSheet
        open
        onOpenChange={onOpenChange}
        card={makeCard('active')}
        isSelf={false}
        hasAdminRole
        isAdmin
        canReset={false}
        pending={false}
        onReissue={onReissue}
        onCancelInvitation={onCancelInvitation}
        onDeactivate={vi.fn()}
        onActivate={onActivate}
        onGrantAdmin={vi.fn()}
        onRevokeAdmin={onRevokeAdmin}
        onResetPassword={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: ui.employees.revokeAdmin }));
    expect(onRevokeAdmin).toHaveBeenCalledTimes(1);

    rerender(
      <MobileEmployeeActionsSheet
        open
        onOpenChange={onOpenChange}
        card={makeCard('deactivated')}
        isSelf={false}
        hasAdminRole={false}
        isAdmin={false}
        canReset={false}
        pending={false}
        onReissue={onReissue}
        onCancelInvitation={onCancelInvitation}
        onDeactivate={vi.fn()}
        onActivate={onActivate}
        onGrantAdmin={vi.fn()}
        onRevokeAdmin={onRevokeAdmin}
        onResetPassword={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: ui.employees.activateEmployee }));
    expect(onActivate).toHaveBeenCalledTimes(1);
  });

  it('при pending=true блокирует все кнопки действий шторки (W9-17)', () => {
    render(
      <MobileEmployeeActionsSheet
        open
        onOpenChange={vi.fn()}
        card={makeCard('active')}
        isSelf={false}
        hasAdminRole
        isAdmin={false}
        canReset
        pending
        onEdit={vi.fn()}
        onReissue={vi.fn()}
        onCancelInvitation={vi.fn()}
        onDeactivate={vi.fn()}
        onActivate={vi.fn()}
        onGrantAdmin={vi.fn()}
        onRevokeAdmin={vi.fn()}
        onResetPassword={vi.fn()}
      />,
    );
    expect(
      (screen.getByRole('button', { name: ui.employees.editProfile }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (screen.getByRole('button', { name: ui.employees.grantAdmin }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole('button', { name: ui.employees.resetLink }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole('button', { name: ui.employees.deactivateEmployee }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });
});
