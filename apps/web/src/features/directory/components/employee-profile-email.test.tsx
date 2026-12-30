// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Permission, type UserCard, ui } from '@nodus/contracts';

import { useAuthStore } from '../../../shared/auth-store.js';
import { patchUserFromJwt } from '../../../shared/auth-admin-mode.js';
import { EmployeeActionsMenu } from './employee-actions-menu.js';
import { EmployeeProfileDialog } from './employee-profile-dialog.js';

const hooks = vi.hoisted(() => ({
  updateSelf: { mutate: vi.fn(), isPending: false },
  updateUser: { mutate: vi.fn(), isPending: false },
  deactivate: { mutate: vi.fn(), isPending: false },
  activate: { mutate: vi.fn(), isPending: false },
  reset: { mutateAsync: vi.fn(), isPending: false },
  reissue: { mutateAsync: vi.fn(), isPending: false },
  cancel: { mutateAsync: vi.fn(), isPending: false },
  changeEmail: { mutateAsync: vi.fn(), isPending: false },
}));

vi.mock('../api/directory-api.js', () => ({
  useUpdateMyProfile: () => hooks.updateSelf,
  useUpdateUser: () => hooks.updateUser,
  useDeactivateUser: () => hooks.deactivate,
  useActivateUser: () => hooks.activate,
  useIssuePasswordReset: () => hooks.reset,
  useReissueInvitation: () => hooks.reissue,
  useCancelInvitation: () => hooks.cancel,
  useChangeUserEmail: () => hooks.changeEmail,
  usePositions: () => ({ data: [] }),
}));

vi.mock('../../../shared/api/departments-list.js', () => ({
  useDepartmentsList: () => [],
}));

vi.mock('../../../shared/api/roles.js', () => ({
  useRoles: () => ({
    data: [{ id: 'r-admin', code: 'admin', name: 'Администратор', permissions: [] }],
  }),
}));

vi.mock('./employee-profile-custom-fields.js', () => ({
  EmployeeProfileCustomFields: () => null,
}));

function makeCard(overrides: Partial<UserCard> = {}): UserCard {
  const now = '2026-12-30T10:00:00.000Z';
  return {
    id: 'user-2',
    email: 'a.ermakovich@passatproekt.by',
    displayName: 'Ермакович Анна',
    status: 'active',
    lastName: 'Ермакович',
    firstName: 'Анна',
    middleName: null,
    managerId: null,
    departmentId: null,
    positionId: null,
    mobilePhone: null,
    city: null,
    officeLocation: null,
    isRemote: false,
    workRate: 1,
    gender: 'female',
    birthDate: null,
    hiredAt: null,
    workdayStart: null,
    avatarUrl: null,
    roles: [],
    customFields: {},
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function wrap(uiNode: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{uiNode}</QueryClientProvider>);
}

function openMenu() {
  fireEvent.pointerDown(screen.getByRole('button', { name: ui.employees.actions }), {
    button: 0,
    pointerType: 'mouse',
  });
}

describe('Смена логина в окне профиля и меню действий (#2043)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({
      status: 'authenticated',
      user: {
        id: 'admin-1',
        email: 'admin@passatproekt.by',
        displayName: 'Админ',
        permissions: [Permission.CORE_ADMIN, Permission.DIRECTORY_MANAGE, Permission.USER_MANAGE],
        canElevateAdmin: true,
        adminModeUntil: '2026-12-30T17:00:00.000Z',
      },
    });
  });

  afterEach(cleanup);

  it('клик по тексту почты в «Редактировать профиль» НЕ открывает диалог, а клик по «Изменить» открывает (регрессия label)', () => {
    wrap(
      <EmployeeProfileDialog open onOpenChange={vi.fn()} card={makeCard()} users={[]} canManage />,
    );

    fireEvent.click(screen.getByText('a.ermakovich@passatproekt.by'));
    expect(screen.queryByText(ui.employees.changeEmailTitle)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: ui.employees.changeEmailInlineAction }));
    expect(screen.getByText(ui.employees.changeEmailTitle)).toBeTruthy();
  });

  it('при выключенном Режиме администратора показывает подсказку «включите Режим администратора» и скрывает кнопку «Изменить»', () => {
    useAuthStore.setState({
      user: {
        id: 'admin-1',
        email: 'admin@passatproekt.by',
        displayName: 'Админ',
        permissions: [Permission.DIRECTORY_MANAGE],
        canElevateAdmin: true,
        adminModeUntil: null,
      },
    });

    wrap(
      <EmployeeProfileDialog open onOpenChange={vi.fn()} card={makeCard()} users={[]} canManage />,
    );

    expect(screen.getByText(`· ${ui.employees.emailLoginNeedAdminModeTag}`)).toBeTruthy();
    expect(screen.queryByRole('button', { name: ui.employees.changeEmailInlineAction })).toBeNull();
  });

  it('после успешной смены логина без несохранённых правок закрывает окно профиля; с новой фамилией — возвращает с пометкой «уже обновлён»', async () => {
    const card = makeCard();
    hooks.changeEmail.mutateAsync.mockResolvedValue({
      id: card.id,
      user: { ...card, email: 'a.grinyuk@passatproekt.by' },
      oldEmail: card.email,
      newEmail: 'a.grinyuk@passatproekt.by',
      revokedSessions: true,
      mailDelivery: { status: 'sent' },
    });

    // Ветка 1: других правок не было → закрывается всё окно профиля.
    const onOpenChange1 = vi.fn();
    wrap(
      <EmployeeProfileDialog open onOpenChange={onOpenChange1} card={card} users={[]} canManage />,
    );
    fireEvent.click(screen.getByRole('button', { name: ui.employees.changeEmailInlineAction }));
    fireEvent.change(screen.getByLabelText(ui.employees.changeEmailNewLabel), {
      target: { value: 'a.grinyuk@passatproekt.by' },
    });
    fireEvent.click(screen.getByRole('button', { name: ui.employees.changeEmailConfirm }));
    await screen.findByText(ui.employees.changeEmailDoneTitle);
    fireEvent.click(screen.getByRole('button', { name: ui.common.close }));
    expect(onOpenChange1).toHaveBeenCalledWith(false);

    cleanup();

    // Ветка 2: пользователь успел изменить фамилию → возврат в форму с черновиком и пометкой «уже обновлён».
    const onOpenChange2 = vi.fn();
    wrap(
      <EmployeeProfileDialog open onOpenChange={onOpenChange2} card={card} users={[]} canManage />,
    );
    fireEvent.change(screen.getByDisplayValue('Ермакович'), { target: { value: 'Гринюк' } });
    fireEvent.click(screen.getByRole('button', { name: ui.employees.changeEmailInlineAction }));
    fireEvent.change(screen.getByLabelText(ui.employees.changeEmailNewLabel), {
      target: { value: 'a.grinyuk@passatproekt.by' },
    });
    fireEvent.click(screen.getByRole('button', { name: ui.employees.changeEmailConfirm }));
    await screen.findByText(ui.employees.changeEmailDoneTitle);
    fireEvent.click(screen.getByRole('button', { name: ui.common.close }));
    expect(onOpenChange2).not.toHaveBeenCalledWith(false);
    await waitFor(() => {
      expect(screen.getByDisplayValue('Гринюк')).toBeTruthy();
      expect(screen.getByText(`· ${ui.employees.emailLoginUpdatedTag}`)).toBeTruthy();
    });
  });

  it('меню «⋯» показывает «Изменить логин (почту)» при CORE_ADMIN (active, invited, deactivated, isSelf) и скрывает без CORE_ADMIN', () => {
    for (const sample of [
      makeCard({ status: 'active' }),
      makeCard({ status: 'invited' }),
      makeCard({ status: 'deactivated' }),
      makeCard({ id: 'admin-1', status: 'active' }),
    ]) {
      wrap(<EmployeeActionsMenu card={sample} />);
      openMenu();
      expect(screen.getByRole('menuitem', { name: ui.employees.changeEmail })).toBeTruthy();
      cleanup();
    }

    useAuthStore.setState({
      user: {
        id: 'admin-1',
        email: 'admin@passatproekt.by',
        displayName: 'HR',
        permissions: [Permission.DIRECTORY_MANAGE],
      },
    });
    wrap(<EmployeeActionsMenu card={makeCard()} />);
    openMenu();
    expect(screen.queryByRole('menuitem', { name: ui.employees.changeEmail })).toBeNull();
  });

  it('patchUserFromJwt обновляет email пользователя из payload свежего access-JWT', () => {
    const payload = btoa(
      JSON.stringify({
        email: 'updated@passatproekt.by',
        permissions: [Permission.CORE_ADMIN],
        adm: true,
        admExp: 1900000000,
      }),
    );
    const fakeJwt = `hdr.${payload}.sig`;
    const patched = patchUserFromJwt(
      { id: 'admin-1', email: 'old@passatproekt.by', displayName: 'Админ', permissions: [] },
      fakeJwt,
    );
    expect(patched.email).toBe('updated@passatproekt.by');
  });
});
