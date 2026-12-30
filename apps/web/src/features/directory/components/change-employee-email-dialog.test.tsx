// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode, errorMessages, ui, type UserCard } from '@nodus/contracts';

import { ApiError } from '../../../shared/api-client.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { ChangeEmployeeEmailDialog } from './change-employee-email-dialog.js';

const apiMock = vi.fn();

vi.mock('../../../shared/api-client.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../shared/api-client.js')>();
  return {
    ...original,
    api: (...args: unknown[]) => apiMock(...args),
  };
});

/** Базовая карточка активного сотрудника для unit-тестов диалога смены логина (#2043). */
function makeCard(overrides: Partial<UserCard> = {}): UserCard {
  const now = '2026-12-30T10:00:00.000Z';
  return {
    id: '22222222-2222-4222-8222-222222222222',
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
    workRate: null,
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

function renderDialog(card: UserCard, onOpenChange = vi.fn()) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return {
    queryClient,
    onOpenChange,
    ...render(
      <QueryClientProvider client={queryClient}>
        <ChangeEmployeeEmailDialog open onOpenChange={onOpenChange} card={card} />
      </QueryClientProvider>,
    ),
  };
}

describe('ChangeEmployeeEmailDialog (#2043)', () => {
  beforeEach(() => {
    apiMock.mockReset();
    useAuthStore.setState({ user: null });
  });

  afterEach(cleanup);

  it('показывает предупреждение при другом домене, отправляет POST и выводит результат с mailDelivery', async () => {
    const card = makeCard();
    const updatedCard = { ...card, email: 'a.grinyuk@other.by' };
    apiMock.mockResolvedValueOnce({
      id: card.id,
      user: updatedCard,
      oldEmail: card.email,
      newEmail: 'a.grinyuk@other.by',
      revokedSessions: true,
      mailDelivery: { status: 'sent' },
    });

    renderDialog(card);

    expect(screen.getByDisplayValue('a.ermakovich@passatproekt.by')).toBeTruthy();

    const input = screen.getByLabelText(ui.employees.changeEmailNewLabel);
    fireEvent.change(input, { target: { value: 'A.Grinyuk@Other.by' } });

    expect(screen.getByText(/Домен нового адреса отличается/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: ui.employees.changeEmailConfirm }));

    await waitFor(() => {
      expect(apiMock).toHaveBeenCalledWith(`/directory/users/${card.id}/change-email`, {
        method: 'POST',
        body: { email: 'a.grinyuk@other.by' },
      });
    });

    expect(await screen.findByText(ui.employees.changeEmailDoneTitle)).toBeTruthy();
    expect(screen.getByText(/Уведомление о смене логина отправлено/)).toBeTruthy();
    expect(screen.getByText(ui.employees.changeEmailSessionsRevokedNote)).toBeTruthy();
  });

  it('валидирует совпадение с текущим логином на клиенте без запроса к API', () => {
    renderDialog(makeCard());

    const input = screen.getByLabelText(ui.employees.changeEmailNewLabel);
    fireEvent.change(input, { target: { value: 'A.ERMAKOVICH@PASSATPROEKT.BY' } });
    fireEvent.click(screen.getByRole('button', { name: ui.employees.changeEmailConfirm }));

    expect(screen.getByText(ui.employees.changeEmailSameAsCurrent)).toBeTruthy();
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('показывает inline-ошибку при занятом адресе (DIRECTORY_EMAIL_TAKEN)', async () => {
    const card = makeCard();
    apiMock.mockRejectedValueOnce(
      new ApiError(ErrorCode.DIRECTORY_EMAIL_TAKEN, 'Email taken', 409),
    );

    renderDialog(card);

    const input = screen.getByLabelText(ui.employees.changeEmailNewLabel);
    fireEvent.change(input, { target: { value: 'taken@passatproekt.by' } });
    fireEvent.click(screen.getByRole('button', { name: ui.employees.changeEmailConfirm }));

    expect(await screen.findByText(errorMessages[ErrorCode.DIRECTORY_EMAIL_TAKEN])).toBeTruthy();
  });

  it('для приглашённого показывает пояснение о перевыпуске ссылки после смены адреса', async () => {
    const card = makeCard({ status: 'invited' });
    apiMock.mockResolvedValueOnce({
      id: card.id,
      user: { ...card, email: 'fixed@passatproekt.by' },
      oldEmail: card.email,
      newEmail: 'fixed@passatproekt.by',
      revokedSessions: false,
    });

    renderDialog(card);

    expect(screen.getByText(ui.employees.changeEmailInvitedNote)).toBeTruthy();

    const input = screen.getByLabelText(ui.employees.changeEmailNewLabel);
    fireEvent.change(input, { target: { value: 'fixed@passatproekt.by' } });
    fireEvent.click(screen.getByRole('button', { name: ui.employees.changeEmailConfirm }));

    expect(await screen.findByText(ui.employees.changeEmailInvitedNextStep)).toBeTruthy();
  });

  it('для самого себя требует повторного ввода нового адреса и показывает текст про сохранение сессии', async () => {
    const card = makeCard({ id: 'self-id', email: 'admin@nodus.by' });
    useAuthStore.setState({
      user: { id: 'self-id', email: 'admin@nodus.by', displayName: 'Админ', permissions: [] },
    });
    apiMock.mockResolvedValueOnce({
      id: card.id,
      user: { ...card, email: 'admin.new@nodus.by' },
      oldEmail: card.email,
      newEmail: 'admin.new@nodus.by',
      revokedSessions: true,
      keptCurrentSession: true,
      mailDelivery: { status: 'sent' },
    });

    renderDialog(card);

    expect(screen.getByText(ui.employees.changeEmailSelfNote)).toBeTruthy();
    const nextInput = screen.getByLabelText(ui.employees.changeEmailNewLabel);
    const repeatInput = screen.getByLabelText(ui.employees.changeEmailRepeatLabel);

    fireEvent.change(nextInput, { target: { value: 'admin.new@nodus.by' } });
    fireEvent.change(repeatInput, { target: { value: 'admin.typo@nodus.by' } });
    fireEvent.click(screen.getByRole('button', { name: ui.employees.changeEmailConfirm }));
    expect(screen.getByText(ui.employees.changeEmailRepeatMismatch)).toBeTruthy();
    expect(apiMock).not.toHaveBeenCalled();

    fireEvent.change(repeatInput, { target: { value: 'admin.new@nodus.by' } });
    fireEvent.click(screen.getByRole('button', { name: ui.employees.changeEmailConfirm }));

    expect(await screen.findByText(ui.employees.changeEmailSelfDoneNote)).toBeTruthy();
  });
});
