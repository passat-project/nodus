// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode, ui } from '@nodus/contracts';

import { ApiError } from '../../../shared/api-client.js';
import { InviteAcceptPage } from './invite-accept-page.js';
import { PasswordResetPage } from './password-reset-page.js';

const hooks = vi.hoisted(() => ({
  info: {} as Record<string, unknown>,
  reset: {} as Record<string, unknown>,
  capabilities: { data: { passwordResetByEmail: false } } as {
    data?: { passwordResetByEmail: boolean };
  },
  navigate: vi.fn(),
  accept: vi.fn(),
  acceptReset: vi.fn(),
}));

vi.mock('@tanstack/react-router', () => ({
  useParams: () => ({ token: 'token-1' }),
  useNavigate: () => hooks.navigate,
}));

vi.mock('../../../shared/api/auth-capabilities-api.js', () => ({
  useAuthCapabilities: () => hooks.capabilities,
}));

vi.mock('../api/invitation-public-api.js', () => ({
  useInvitationInfo: () => hooks.info,
  usePasswordResetInfo: () => hooks.reset,
  useAcceptInvitation: () => ({ mutateAsync: hooks.accept }),
  useAcceptPasswordReset: () => ({ mutateAsync: hooks.acceptReset }),
}));

vi.mock('../components/token-password-form.js', () => ({
  TokenPasswordForm: ({ mode }: { mode: string }) => <div>form:{mode}</div>,
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('публичные страницы приглашения/сброса (#101)', () => {
  it('приглашение: загрузка → недействительная ссылка → форма', () => {
    hooks.info = { isLoading: true, isError: false, data: undefined };
    const { rerender } = render(<InviteAcceptPage />);
    expect(screen.getByText(ui.common.loading)).toBeTruthy();

    hooks.info = {
      isLoading: false,
      isError: true,
      error: new ApiError('INVITATION_INVALID', 'bad', 400),
      data: undefined,
    };
    rerender(<InviteAcceptPage />);
    expect(screen.getByText(ui.employees.invitePageInvalid)).toBeTruthy();

    hooks.info = {
      isLoading: false,
      isError: true,
      error: new ApiError('INVITATION_ALREADY_USED', 'used', 409),
      data: undefined,
    };
    rerender(<InviteAcceptPage />);
    expect(screen.getByText(ui.employees.invitePageUsed)).toBeTruthy();

    hooks.info = {
      isLoading: false,
      isError: false,
      data: {
        kind: 'invite',
        displayName: 'Новиков Иван',
        email: 'new@nodus.by',
        departmentName: 'Отдел',
        positionName: 'Инженер',
        expiresAt: new Date().toISOString(),
      },
    };
    rerender(<InviteAcceptPage />);
    expect(screen.getByText('form:invite')).toBeTruthy();
  });

  it('сброс: загрузка → недействительная ссылка (с почтой и без, В3) → форма', () => {
    hooks.capabilities = { data: { passwordResetByEmail: false } };
    hooks.reset = { isLoading: true, isError: false, data: undefined };
    const { rerender } = render(<PasswordResetPage />);
    expect(screen.getByText(ui.common.loading)).toBeTruthy();

    hooks.reset = {
      isLoading: false,
      isError: true,
      error: new ApiError('PASSWORD_RESET_INVALID', 'bad', 400),
      data: undefined,
    };
    rerender(<PasswordResetPage />);
    expect(screen.getByText(ui.employees.resetPageInvalid)).toBeTruthy();
    expect(screen.getByText(ui.employees.resetPageInvalidHint)).toBeTruthy();
    expect(screen.queryByRole('button', { name: ui.employees.resetPageRequestNew })).toBeNull();

    hooks.capabilities = { data: { passwordResetByEmail: true } };
    rerender(<PasswordResetPage />);
    fireEvent.click(screen.getByRole('button', { name: ui.employees.resetPageRequestNew }));
    expect(hooks.navigate).toHaveBeenCalledWith({ to: '/forgot-password' });

    hooks.reset = {
      isLoading: false,
      isError: false,
      data: {
        kind: 'reset',
        displayName: 'Воронич Алина',
        email: 'a@nodus.by',
        expiresAt: new Date().toISOString(),
      },
    };
    rerender(<PasswordResetPage />);
    expect(screen.getByText('form:reset')).toBeTruthy();
  });

  it('приглашение и сброс различают INVITATION_ALREADY_USED, RATE_LIMITED и сетевые/5xx ошибки с retry (W9-16)', () => {
    const refetchInvite = vi.fn();
    hooks.info = {
      isLoading: false,
      isError: true,
      error: new ApiError(ErrorCode.RATE_LIMITED, 'limit', 429),
      data: undefined,
      refetch: refetchInvite,
    };
    const { rerender, unmount } = render(<InviteAcceptPage />);
    expect(screen.getByText(ui.auth.forgotPasswordRateLimited)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.common.retry }));
    expect(refetchInvite).toHaveBeenCalledTimes(1);

    hooks.info = {
      isLoading: false,
      isError: true,
      error: new ApiError(ErrorCode.INTERNAL_ERROR, 'down', 503),
      data: undefined,
      refetch: refetchInvite,
    };
    rerender(<InviteAcceptPage />);
    expect(screen.getByText(ui.common.loadError)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.common.retry }));
    expect(refetchInvite).toHaveBeenCalledTimes(2);
    unmount();

    const refetchReset = vi.fn();
    hooks.reset = {
      isLoading: false,
      isError: true,
      error: new ApiError(ErrorCode.INVITATION_ALREADY_USED, 'used', 409),
      data: undefined,
      refetch: refetchReset,
    };
    const resetView = render(<PasswordResetPage />);
    expect(screen.getByText(ui.employees.resetPageUsed)).toBeTruthy();
    expect(screen.getByText(ui.employees.resetPageUsedHint)).toBeTruthy();

    hooks.reset = {
      isLoading: false,
      isError: true,
      error: new ApiError(ErrorCode.RATE_LIMITED, 'limit', 429),
      data: undefined,
      refetch: refetchReset,
    };
    resetView.rerender(<PasswordResetPage />);
    expect(screen.getByText(ui.auth.forgotPasswordRateLimited)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.common.retry }));
    expect(refetchReset).toHaveBeenCalledTimes(1);

    hooks.reset = {
      isLoading: false,
      isError: true,
      error: new TypeError('Failed to fetch'),
      data: undefined,
      refetch: refetchReset,
    };
    resetView.rerender(<PasswordResetPage />);
    expect(screen.getByText(ui.common.loadError)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.common.retry }));
    expect(refetchReset).toHaveBeenCalledTimes(2);
  });
});
