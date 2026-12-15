// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode, ui } from '@nodus/contracts';

import { saveForgotPasswordPrefill } from '../../../shared/api/auth-capabilities-api.js';
import { ApiError } from '../../../shared/api-client.js';
import { ForgotPasswordPage } from './forgot-password-page.js';

const hooks = vi.hoisted(() => ({
  navigate: vi.fn(),
  refetch: vi.fn(),
  mutateAsync: vi.fn(),
  capabilities: {
    data: { passwordResetByEmail: true } as { passwordResetByEmail: boolean } | undefined,
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  },
  isMutationPending: false,
}));

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => hooks.navigate,
}));

vi.mock('../../../shared/api/auth-capabilities-api.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../../shared/api/auth-capabilities-api.js')>();
  return {
    ...actual,
    useAuthCapabilities: () => ({ ...hooks.capabilities, refetch: hooks.refetch }),
    useRequestPasswordReset: () => ({
      mutateAsync: hooks.mutateAsync,
      isPending: hooks.isMutationPending,
    }),
  };
});

beforeEach(() => {
  sessionStorage.clear();
  hooks.capabilities = {
    data: { passwordResetByEmail: true },
    isPending: false,
    isError: false,
    refetch: hooks.refetch,
  };
  hooks.isMutationPending = false;
  hooks.mutateAsync.mockResolvedValue({ accepted: true });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('ForgotPasswordPage (#1486)', () => {
  it('подставляет почту из prefill, отправляет запрос и показывает нейтральный экран с таймером', async () => {
    saveForgotPasswordPrefill('petrov@passatproekt.by');
    render(<ForgotPasswordPage />);

    const input = screen.getByLabelText(ui.auth.email) as HTMLInputElement;
    expect(input.value).toBe('petrov@passatproekt.by');

    fireEvent.click(screen.getByRole('button', { name: ui.auth.forgotPasswordSubmit }));

    await waitFor(() =>
      expect(hooks.mutateAsync).toHaveBeenCalledWith({ email: 'petrov@passatproekt.by' }),
    );
    const heading = await screen.findByRole('heading', { name: ui.auth.forgotPasswordSentTitle });
    expect(document.activeElement).toBe(heading);
    expect(screen.getByText(/petrov@passatproekt\.by/)).toBeTruthy();

    const resendBtn = screen.getByRole('button', {
      name: new RegExp(ui.auth.forgotPasswordResendWaitPrefix),
    }) as HTMLButtonElement;
    expect(resendBtn.disabled).toBe(true);
  });

  it('показывает сообщение о превышении лимита при 429 RATE_LIMITED', async () => {
    hooks.mutateAsync.mockRejectedValueOnce(new ApiError(ErrorCode.RATE_LIMITED, 'Too many', 429));
    render(<ForgotPasswordPage />);

    fireEvent.change(screen.getByLabelText(ui.auth.email), {
      target: { value: 'petrov@passatproekt.by' },
    });
    fireEvent.click(screen.getByRole('button', { name: ui.auth.forgotPasswordSubmit }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(ui.auth.forgotPasswordRateLimited);
  });

  it('показывает состояние выключенной почты и кнопку возврата ко входу', () => {
    hooks.capabilities = {
      data: { passwordResetByEmail: false },
      isPending: false,
      isError: false,
      refetch: hooks.refetch,
    };
    render(<ForgotPasswordPage />);

    expect(screen.getByRole('status').textContent).toContain(ui.auth.forgotPasswordDisabledHint);
    fireEvent.click(screen.getByRole('button', { name: ui.auth.forgotPasswordBackToLogin }));
    expect(hooks.navigate).toHaveBeenCalledWith({ to: '/login' });
  });

  it('при ошибке загрузки capabilities показывает ошибку и кнопку «Повторить» (C4)', () => {
    hooks.capabilities = {
      data: undefined,
      isPending: false,
      isError: true,
      refetch: hooks.refetch,
    };
    render(<ForgotPasswordPage />);

    expect(screen.getByRole('alert').textContent).toContain(ui.auth.forgotPasswordLoadError);
    fireEvent.click(screen.getByRole('button', { name: ui.auth.forgotPasswordRetry }));
    expect(hooks.refetch).toHaveBeenCalledTimes(1);
  });

  it('разблокирует повторную отправку по истечении cooldown 120 с', async () => {
    vi.useFakeTimers();
    render(<ForgotPasswordPage />);
    fireEvent.change(screen.getByLabelText(ui.auth.email), {
      target: { value: 'petrov@passatproekt.by' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: ui.auth.forgotPasswordSubmit }));
    });
    await act(async () => {
      vi.advanceTimersByTime(120_000);
    });
    const resend = screen.getByRole('button', {
      name: ui.auth.forgotPasswordResend,
    }) as HTMLButtonElement;
    expect(resend.disabled).toBe(false);
  });

  it('не размонтирует форму при ошибке фонового рефетча capabilities, если кэш уже содержит data', () => {
    hooks.capabilities = {
      data: { passwordResetByEmail: true },
      isPending: false,
      isError: true,
      refetch: hooks.refetch,
    };
    render(<ForgotPasswordPage />);

    expect(screen.getByRole('heading', { name: ui.auth.forgotPasswordTitle })).toBeTruthy();
    expect(screen.queryByText(ui.auth.forgotPasswordLoadError)).toBeNull();
  });
});
