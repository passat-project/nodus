// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser, InvitationInfo, PasswordResetInfo } from '@nodus/contracts';
import { ErrorCode, ui } from '@nodus/contracts';

import { ApiError } from '../../../shared/api-client.js';
import { TokenPasswordForm } from './token-password-form.js';

const auth = vi.hoisted(() => ({
  login: vi.fn(async () => undefined),
  logout: vi.fn(async () => undefined),
  user: null as AuthUser | null,
  navigate: vi.fn(async () => undefined),
}));

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => auth.navigate }));
vi.mock('../../../shared/auth-store.js', () => ({
  useAuthStore: Object.assign(
    (selector: (state: unknown) => unknown) =>
      selector({ login: auth.login, logout: auth.logout, user: auth.user }),
    {
      getState: () => ({ login: auth.login, logout: auth.logout, user: auth.user }),
    },
  ),
}));

const INFO: InvitationInfo = {
  kind: 'invite',
  displayName: 'Новиков Иван',
  email: 'new@nodus.by',
  departmentName: 'Проектный отдел',
  positionName: 'Инженер',
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
};

const RESET: PasswordResetInfo = {
  kind: 'reset',
  displayName: 'Воронич Алина',
  email: 'a.voronich@nodus.by',
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  auth.user = null;
});

describe('TokenPasswordForm (#101)', () => {
  it('подсказка политики видна и на приглашении, и на сбросе', () => {
    const { unmount } = render(<TokenPasswordForm info={INFO} mode="invite" onAccept={vi.fn()} />);
    expect(screen.getByText(ui.employees.invitePagePasswordHint)).toBeTruthy();
    unmount();
    render(<TokenPasswordForm info={RESET} mode="reset" onAccept={vi.fn()} />);
    expect(screen.getByText(ui.employees.invitePagePasswordHint)).toBeTruthy();
  });

  it('слабый пароль — точная ошибка до запроса, без общего VALIDATION_FAILED', () => {
    const onAccept = vi.fn();
    render(<TokenPasswordForm info={INFO} mode="invite" onAccept={onAccept} />);
    fireEvent.change(screen.getByLabelText(ui.employees.invitePagePassword), {
      target: { value: 'short' },
    });
    fireEvent.change(screen.getByLabelText(ui.employees.invitePagePasswordRepeat), {
      target: { value: 'short' },
    });
    fireEvent.click(screen.getByRole('button', { name: ui.employees.invitePageSubmit }));
    const alert = screen.getByRole('alert').textContent ?? '';
    expect(alert).toContain(ui.employees.passwordTooShort);
    expect(alert).toContain(ui.employees.passwordNeedsUpper);
    expect(onAccept).not.toHaveBeenCalled();
  });

  it('reset-страница: та же проверка политики', () => {
    const onAccept = vi.fn();
    render(<TokenPasswordForm info={RESET} mode="reset" onAccept={onAccept} />);
    fireEvent.change(screen.getByLabelText(ui.employees.invitePagePassword), {
      target: { value: 'short' },
    });
    fireEvent.change(screen.getByLabelText(ui.employees.invitePagePasswordRepeat), {
      target: { value: 'short' },
    });
    fireEvent.click(screen.getByRole('button', { name: ui.employees.resetPageSubmit }));
    expect(screen.getByRole('alert').textContent).toContain(ui.employees.passwordTooShort);
    expect(onAccept).not.toHaveBeenCalled();
  });

  it('несовпадение паролей — ошибка до запроса', () => {
    const onAccept = vi.fn();
    render(<TokenPasswordForm info={INFO} mode="invite" onAccept={onAccept} />);
    fireEvent.change(screen.getByLabelText(ui.employees.invitePagePassword), {
      target: { value: 'Strong#Pass123' },
    });
    fireEvent.change(screen.getByLabelText(ui.employees.invitePagePasswordRepeat), {
      target: { value: 'Strong#Pass124' },
    });
    fireEvent.click(screen.getByRole('button', { name: ui.employees.invitePageSubmit }));
    expect(screen.getByRole('alert').textContent).toBe(ui.employees.passwordMismatch);
    expect(onAccept).not.toHaveBeenCalled();
  });

  it('успех: пароль с # проходит, accept → login → редирект на Главную', async () => {
    const onAccept = vi.fn(async () => ({ id: 'user-1', email: 'new@nodus.by' }));
    render(<TokenPasswordForm info={INFO} mode="invite" onAccept={onAccept} />);
    fireEvent.change(screen.getByLabelText(ui.employees.invitePagePassword), {
      target: { value: 'Strong#Pass123' },
    });
    fireEvent.change(screen.getByLabelText(ui.employees.invitePagePasswordRepeat), {
      target: { value: 'Strong#Pass123' },
    });
    fireEvent.click(screen.getByRole('button', { name: ui.employees.invitePageSubmit }));
    await waitFor(() => expect(onAccept).toHaveBeenCalledTimes(1));
    expect(onAccept).toHaveBeenCalledWith({ email: 'new@nodus.by', password: 'Strong#Pass123' });
    expect(auth.login).toHaveBeenCalledWith('new@nodus.by', 'Strong#Pass123');
    expect(auth.navigate).toHaveBeenCalledWith({ to: '/' });
  });

  it('reset-страница показывает карточку сброса и сохраняет пароль', async () => {
    const onAccept = vi.fn(async () => ({ id: 'user-1', email: 'a.voronich@nodus.by' }));
    render(<TokenPasswordForm info={RESET} mode="reset" onAccept={onAccept} />);
    expect(screen.getByText(ui.employees.resetPageTitle)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(ui.employees.invitePagePassword), {
      target: { value: 'Strong#Pass123' },
    });
    fireEvent.change(screen.getByLabelText(ui.employees.invitePagePasswordRepeat), {
      target: { value: 'Strong#Pass123' },
    });
    fireEvent.click(screen.getByRole('button', { name: ui.employees.resetPageSubmit }));
    await waitFor(() => expect(onAccept).toHaveBeenCalledTimes(1));
    expect(auth.login).toHaveBeenCalledWith('a.voronich@nodus.by', 'Strong#Pass123');
  });

  it('серверный VALIDATION_FAILED по паролю — адресная ошибка под полем', async () => {
    const onAccept = vi.fn(async () => {
      throw new ApiError(ErrorCode.VALIDATION_FAILED, 'Validation failed', 400, {
        issues: [{ path: 'password', code: 'custom', message: 'Password policy' }],
      });
    });
    render(<TokenPasswordForm info={INFO} mode="invite" onAccept={onAccept} />);
    fireEvent.change(screen.getByLabelText(ui.employees.invitePagePassword), {
      target: { value: 'Strong#Pass123' },
    });
    fireEvent.change(screen.getByLabelText(ui.employees.invitePagePasswordRepeat), {
      target: { value: 'Strong#Pass123' },
    });
    fireEvent.click(screen.getByRole('button', { name: ui.employees.invitePageSubmit }));
    expect(await screen.findByText(ui.employees.passwordInvalid)).toBeTruthy();
  });

  it('вошедший другой учёткой — сначала подтверждение смены сессии', () => {
    auth.user = {
      id: 'admin-1',
      email: 'admin@nodus.by',
      displayName: 'Админ',
      permissions: [],
    };
    const onAccept = vi.fn();
    render(<TokenPasswordForm info={INFO} mode="invite" onAccept={onAccept} />);
    expect(screen.getByText(/Продолжить вход под приглашённым сотрудником/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.employees.invitePageContinue }));
    expect(screen.getByLabelText(ui.employees.invitePagePassword)).toBeTruthy();
  });

  it('оба поля пароля имеют независимые переключатели видимости (#1641)', () => {
    render(<TokenPasswordForm info={INFO} mode="invite" onAccept={vi.fn()} />);
    const passwordInput = screen.getByLabelText(
      ui.employees.invitePagePassword,
    ) as HTMLInputElement;
    const repeatInput = screen.getByLabelText(
      ui.employees.invitePagePasswordRepeat,
    ) as HTMLInputElement;
    const toggles = screen.getAllByRole('button', { name: ui.auth.showPassword });

    expect(toggles).toHaveLength(2);
    expect(passwordInput.type).toBe('password');
    expect(repeatInput.type).toBe('password');

    // Открываем только первое поле — второе остаётся скрытым.
    fireEvent.click(toggles[0]!);
    expect(passwordInput.type).toBe('text');
    expect(passwordInput.getAttribute('type')).toBe('text');
    expect(toggles[0]!.getAttribute('aria-pressed')).toBe('true');
    expect(repeatInput.type).toBe('password');
    expect(toggles[1]!.getAttribute('aria-pressed')).toBe('false');

    // Открываем второе поле — оба открыты, затем закрываем первое.
    fireEvent.click(toggles[1]!);
    expect(repeatInput.type).toBe('text');
    expect(toggles[1]!.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(toggles[0]!);
    expect(passwordInput.type).toBe('password');
    expect(repeatInput.type).toBe('text');
  });

  it('сначала вызывает onAccept, затем logout активной сессии (ошибка logout не ломает login) (W9-16)', async () => {
    auth.user = {
      id: 'admin-1',
      email: 'admin@nodus.by',
      displayName: 'Админ',
      permissions: [],
    };
    const order: string[] = [];
    const onAccept = vi.fn(async () => {
      order.push('accept');
      return { id: 'user-1', email: 'new@nodus.by' };
    });
    auth.logout.mockImplementationOnce(async () => {
      order.push('logout');
      throw new Error('network error');
    });
    auth.login.mockImplementationOnce(async () => {
      order.push('login');
    });

    render(<TokenPasswordForm info={INFO} mode="invite" onAccept={onAccept} />);
    fireEvent.click(screen.getByRole('button', { name: ui.employees.invitePageContinue }));
    fireEvent.change(screen.getByLabelText(ui.employees.invitePagePassword), {
      target: { value: 'Strong#Pass123' },
    });
    fireEvent.change(screen.getByLabelText(ui.employees.invitePagePasswordRepeat), {
      target: { value: 'Strong#Pass123' },
    });
    fireEvent.click(screen.getByRole('button', { name: ui.employees.invitePageSubmit }));

    await waitFor(() => expect(auth.navigate).toHaveBeenCalledWith({ to: '/' }));
    expect(order).toEqual(['accept', 'logout', 'login']);
  });

  it('при ошибке login после успешного onAccept показывает экран успеха и повторяет только login (W9-16)', async () => {
    const onAccept = vi.fn(async () => ({ id: 'user-1', email: 'a.voronich@nodus.by' }));
    auth.login.mockRejectedValueOnce(new ApiError(ErrorCode.INTERNAL_ERROR, 'boom', 500));

    render(<TokenPasswordForm info={RESET} mode="reset" onAccept={onAccept} />);
    fireEvent.change(screen.getByLabelText(ui.employees.invitePagePassword), {
      target: { value: 'Strong#Pass123' },
    });
    fireEvent.change(screen.getByLabelText(ui.employees.invitePagePasswordRepeat), {
      target: { value: 'Strong#Pass123' },
    });
    fireEvent.click(screen.getByRole('button', { name: ui.employees.resetPageSubmit }));

    expect(await screen.findByText(ui.employees.resetPageSavedTitle)).toBeTruthy();
    expect(screen.getByText(ui.employees.tokenLoginFailedHint)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: ui.employees.tokenRetryLogin }));
    await waitFor(() => expect(auth.navigate).toHaveBeenCalledWith({ to: '/' }));
    expect(onAccept).toHaveBeenCalledTimes(1);
    expect(auth.login).toHaveBeenCalledTimes(2);
  });

  it('защищает от двойного сабмита синхронным submittingRef (W9-16)', async () => {
    let resolveAccept!: (value: unknown) => void;
    const onAccept = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveAccept = resolve;
        }),
    );
    const { container } = render(
      <TokenPasswordForm info={INFO} mode="invite" onAccept={onAccept} />,
    );
    fireEvent.change(screen.getByLabelText(ui.employees.invitePagePassword), {
      target: { value: 'Strong#Pass123' },
    });
    fireEvent.change(screen.getByLabelText(ui.employees.invitePagePasswordRepeat), {
      target: { value: 'Strong#Pass123' },
    });
    const form = container.querySelector('form')!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(onAccept).toHaveBeenCalledTimes(1);

    resolveAccept({ id: 'user-1', email: 'new@nodus.by' });
    await waitFor(() => expect(auth.navigate).toHaveBeenCalledWith({ to: '/' }));
  });
});
