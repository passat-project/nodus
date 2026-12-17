// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { consumeForgotPasswordPrefill } from '../../../shared/api/auth-capabilities-api.js';
import { LoginPage } from './login-page.js';

const hooks = vi.hoisted(() => ({
  navigate: vi.fn(),
  login: vi.fn(),
  capabilities: {
    data: { passwordResetByEmail: true } as { passwordResetByEmail: boolean } | undefined,
    isPending: false,
    isError: false,
  },
}));

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => hooks.navigate,
}));

vi.mock('../../../shared/auth-store.js', () => ({
  useAuthStore: (selector: (s: { login: typeof hooks.login }) => unknown) =>
    selector({ login: hooks.login }),
}));

vi.mock('../../../shared/api/auth-capabilities-api.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../../shared/api/auth-capabilities-api.js')>();
  return {
    ...actual,
    useAuthCapabilities: () => hooks.capabilities,
  };
});

beforeEach(() => {
  sessionStorage.clear();
  hooks.capabilities = {
    data: { passwordResetByEmail: true },
    isPending: false,
    isError: false,
  };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('LoginPage — «Забыли пароль?» (#1486, В2)', () => {
  it('переходит на /forgot-password и передаёт введённый email в sessionStorage', () => {
    render(<LoginPage />);
    fireEvent.change(screen.getByLabelText(ui.auth.email), {
      target: { value: '  ivanov@passatproekt.by  ' },
    });
    fireEvent.click(screen.getByRole('button', { name: ui.auth.forgotPasswordLink }));

    expect(hooks.navigate).toHaveBeenCalledWith({ to: '/forgot-password' });
    expect(consumeForgotPasswordPrefill()).toBe('ivanov@passatproekt.by');
    // Повторное чтение пусто (одноразовое потребление).
    expect(consumeForgotPasswordPrefill()).toBe('');
  });

  it('при выключенной системной почте показывает подсказку обратиться к администратору', () => {
    hooks.capabilities = {
      data: { passwordResetByEmail: false },
      isPending: false,
      isError: false,
    };
    render(<LoginPage />);
    fireEvent.click(screen.getByRole('button', { name: ui.auth.forgotPasswordLink }));

    expect(hooks.navigate).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toContain(ui.auth.forgotPasswordDisabledHint);
  });

  it('во время загрузки или при ошибке capabilities ведёт на /forgot-password (C4)', () => {
    hooks.capabilities = { data: undefined, isPending: true, isError: false };
    render(<LoginPage />);
    fireEvent.click(screen.getByRole('button', { name: ui.auth.forgotPasswordLink }));

    expect(hooks.navigate).toHaveBeenCalledWith({ to: '/forgot-password' });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('кнопка-глазик переключает видимость пароля по клику (#1641)', () => {
    render(<LoginPage />);
    // Нечёткий поиск по «Пароль» должен находить только поле ввода, а не кнопку-глазик.
    const input = screen.getByLabelText(ui.auth.password, { exact: false }) as HTMLInputElement;
    const toggle = screen.getByRole('button', { name: ui.auth.showPassword });

    expect(input.type).toBe('password');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(toggle);
    expect(input.type).toBe('text');
    expect(toggle.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(toggle);
    expect(input.type).toBe('password');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
  });
});
