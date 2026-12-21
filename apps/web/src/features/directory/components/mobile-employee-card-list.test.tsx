// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type UserListItem } from '@nodus/contracts';

vi.mock('../../../shared/absences/absence-badge.js', () => ({
  AbsenceBadge: () => null,
}));

vi.mock('./employee-presence-avatar.js', () => ({
  EmployeePresenceAvatar: ({ user }: { user: UserListItem }) => (
    <span data-testid={`avatar-${user.id}`} />
  ),
}));

import { MobileEmployeeCardList } from './mobile-employee-card-list.js';

function makeUser(overrides: Partial<UserListItem> = {}): UserListItem {
  return {
    id: 'u-1',
    displayName: 'Елена Морозова',
    email: 'morozova@nodus.by',
    avatarUrl: null,
    status: 'active',
    positionName: 'Главный инженер проекта',
    departmentName: 'Отдел ГИП',
    managerId: null,
    ...overrides,
  } as unknown as UserListItem;
}

describe('MobileEmployeeCardList', () => {
  afterEach(() => {
    cleanup();
  });

  it('рендерит карточку сотрудника со ссылкой mailto: и открывает профиль по клику', () => {
    const onOpenEmployee = vi.fn();
    const user = makeUser();
    render(
      <MobileEmployeeCardList users={[user]} isLoading={false} onOpenEmployee={onOpenEmployee} />,
    );

    expect(screen.getByText('Елена Морозова')).toBeTruthy();
    expect(screen.getByText('Главный инженер проекта')).toBeTruthy();
    expect(screen.getByText('Отдел ГИП')).toBeTruthy();

    const mailLink = screen.getByRole('link');
    expect(mailLink.getAttribute('href')).toBe('mailto:morozova@nodus.by');
    // Клик по mailto: не открывает карточку сотрудника (stopPropagation)
    fireEvent.click(mailLink);
    expect(onOpenEmployee).not.toHaveBeenCalled();

    const card = screen.getByRole('button');
    fireEvent.click(card);
    fireEvent.keyDown(card, { key: 'Enter' });
    expect(onOpenEmployee).toHaveBeenCalledTimes(2);
    expect(onOpenEmployee).toHaveBeenCalledWith(user);
  });

  it('отображает скелетоны при загрузке и пустое состояние при пустом списке', () => {
    const { rerender, container } = render(
      <MobileEmployeeCardList users={[]} isLoading onOpenEmployee={vi.fn()} />,
    );
    expect(container.querySelectorAll('.h-20').length).toBe(5);

    rerender(<MobileEmployeeCardList users={[]} isLoading={false} onOpenEmployee={vi.fn()} />);
    expect(screen.getByText('Ничего не найдено')).toBeTruthy();
  });

  it('показывает состояние ошибки и кнопку «Повторить» при isError (W9-18)', () => {
    const onRetry = vi.fn();
    render(
      <MobileEmployeeCardList
        users={[]}
        isLoading={false}
        isError
        onRetry={onRetry}
        onOpenEmployee={vi.fn()}
      />,
    );
    expect(screen.getByText(ui.common.loadError)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.common.retry }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
