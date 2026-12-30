// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode, ui, type SessionInfo } from '@nodus/contracts';

import { ApiError } from '../../../shared/api-client.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { AccountSecurityDialog } from './account-security-dialog.js';

const apiMock = vi.hoisted(() => vi.fn());
const toastSuccess = vi.hoisted(() => vi.fn());
const toastError = vi.hoisted(() => vi.fn());

vi.mock('../../../shared/api-client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../shared/api-client.js')>();
  return { ...actual, api: apiMock };
});

vi.mock('sonner', () => ({
  toast: { success: toastSuccess, error: toastError },
}));

const CURRENT_ID = '00000000-0000-4000-8000-000000000201';
const OTHER_ID = '00000000-0000-4000-8000-000000000202';

const SESSIONS: SessionInfo[] = [
  {
    id: OTHER_ID,
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0',
    ip: '10.0.10.55',
    createdAt: '2026-12-29T09:00:00.000Z',
    expiresAt: '2027-01-28T09:00:00.000Z',
    current: false,
  },
  {
    id: CURRENT_ID,
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
    ip: '10.0.10.24',
    createdAt: '2026-12-30T10:00:00.000Z',
    expiresAt: '2027-01-29T10:00:00.000Z',
    current: true,
  },
];

function renderDialog(onOpenChange = vi.fn()) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return {
    client,
    onOpenChange,
    ...render(
      <QueryClientProvider client={client}>
        <AccountSecurityDialog open onOpenChange={onOpenChange} />
      </QueryClientProvider>,
    ),
  };
}

describe('AccountSecurityDialog (#2060)', () => {
  beforeEach(() => {
    apiMock.mockReset();
    toastSuccess.mockReset();
    toastError.mockReset();
  });

  afterEach(() => {
    cleanup();
    useAuthStore.setState({ status: 'anonymous', accessToken: null, user: null });
  });

  it('показывает текущую сессию первой без кнопки «Завершить» и позволяет завершить вторую', async () => {
    let serverSessions = [...SESSIONS];
    apiMock.mockImplementation(async (path: string, opts?: { method?: string }) => {
      if (path === '/auth/sessions' && (!opts?.method || opts.method === 'GET')) {
        return [...serverSessions];
      }
      if (path === `/auth/sessions/${OTHER_ID}` && opts?.method === 'DELETE') {
        serverSessions = serverSessions.filter((s) => s.id !== OTHER_ID);
        return undefined;
      }
      throw new Error(`Unexpected call: ${path}`);
    });

    renderDialog();

    await waitFor(() => expect(screen.getByTestId('session-row-current')).not.toBeNull());
    expect(screen.getByText('Chrome · Windows')).not.toBeNull();
    expect(screen.getByText('Firefox · Linux')).not.toBeNull();
    expect(screen.getByText(ui.auth.securitySessionCurrentBadge)).not.toBeNull();

    const revokeButtons = screen.getAllByRole('button', { name: ui.auth.securitySessionRevoke });
    expect(revokeButtons).toHaveLength(1);
    fireEvent.click(revokeButtons[0]!);

    await waitFor(() => {
      expect(apiMock).toHaveBeenCalledWith(`/auth/sessions/${OTHER_ID}`, { method: 'DELETE' });
    });
    await waitFor(() => {
      expect(screen.queryByText('Firefox · Linux')).toBeNull();
    });
    expect(toastSuccess).toHaveBeenCalledWith(ui.auth.securitySessionRevokedToast);
    expect(screen.getByText(ui.auth.securitySessionsOnlyCurrent)).not.toBeNull();
  });

  it('вкладка «Смена пароля»: проверяет политику, показывает ошибку неверного пароля и сохраняет новый', async () => {
    const onOpenChange = vi.fn();
    let failFirst = true;
    apiMock.mockImplementation(async (path: string, opts?: { method?: string; body?: unknown }) => {
      if (path === '/auth/sessions') return [...SESSIONS];
      if (path === '/auth/change-password' && opts?.method === 'POST') {
        if (failFirst) {
          failFirst = false;
          throw new ApiError(ErrorCode.AUTH_INVALID_CREDENTIALS, 'Invalid password', 401);
        }
        return undefined;
      }
      throw new Error(`Unexpected call: ${path}`);
    });

    renderDialog(onOpenChange);
    await waitFor(() => expect(screen.getByTestId('session-row-current')).not.toBeNull());

    const passwordTab = screen.getByRole('tab', { name: ui.auth.securityTabPassword });
    fireEvent.mouseDown(passwordTab);
    fireEvent.click(passwordTab);

    const oldInput = await screen.findByLabelText(ui.auth.securityCurrentPasswordLabel);
    const newInput = screen.getByLabelText(ui.auth.securityNewPasswordLabel);
    const repeatInput = screen.getByLabelText(ui.auth.securityRepeatPasswordLabel);
    const submitBtn = screen.getByRole('button', { name: ui.auth.securityPasswordSubmit });

    // Слабый пароль отклоняется клиентски до запроса к API.
    fireEvent.change(oldInput, { target: { value: 'OldPass123!Aa' } });
    fireEvent.change(newInput, { target: { value: 'weak' } });
    fireEvent.change(repeatInput, { target: { value: 'weak' } });
    fireEvent.click(submitBtn);
    expect(screen.getByRole('alert').textContent).toContain(ui.employees.passwordTooShort);

    // Ошибка неверного текущего пароля от сервера показывается под полем.
    fireEvent.change(newInput, { target: { value: 'NewStrong2026!A' } });
    fireEvent.change(repeatInput, { target: { value: 'NewStrong2026!A' } });
    fireEvent.click(submitBtn);
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe(ui.auth.adminModeInvalidPassword);
    });

    // Повторная успешная смена пароля закрывает диалог с тостом.
    fireEvent.change(oldInput, { target: { value: 'RightPass2026!A' } });
    fireEvent.click(submitBtn);
    await waitFor(() => {
      expect(apiMock).toHaveBeenCalledWith('/auth/change-password', {
        method: 'POST',
        body: { oldPassword: 'RightPass2026!A', newPassword: 'NewStrong2026!A' },
      });
    });
    expect(toastSuccess).toHaveBeenCalledWith(ui.auth.securityPasswordChangedToast);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('показывает ошибку загрузки сессий с повтором, оптимистично убирает и откатывает сбой отзыва, обновляет режим админа до рефетча и не хранит пароль в MutationCache', async () => {
    let sessionsCalls = 0;
    let revokeMode: 'fail500' | 'fail404' = 'fail500';
    let pwdMode: 'validation' | 'server' | 'ok' = 'validation';
    const order: string[] = [];
    const pendingRevoke: { reject: ((err: unknown) => void) | null } = { reject: null };
    const tryRefresh = vi.fn().mockImplementation(async () => {
      order.push('tryRefresh');
      return true;
    });
    useAuthStore.setState({
      status: 'authenticated',
      accessToken: 'tok',
      user: {
        id: CURRENT_ID,
        email: 'a@nodus.local',
        displayName: 'Сотрудник',
        permissions: [],
        adminModeUntil: '2026-12-30T20:00:00.000Z',
      },
      tryRefresh,
    });

    apiMock.mockImplementation(async (path: string, opts?: { method?: string }) => {
      if (path === '/auth/sessions') {
        sessionsCalls += 1;
        order.push(`sessions#${sessionsCalls}`);
        if (sessionsCalls === 1) throw new Error('network');
        return [...SESSIONS];
      }
      if (path === `/auth/sessions/${OTHER_ID}` && opts?.method === 'DELETE') {
        if (revokeMode === 'fail500') {
          revokeMode = 'fail404';
          return new Promise((_, reject) => {
            pendingRevoke.reject = reject;
          });
        }
        throw new ApiError(ErrorCode.NOT_FOUND, 'gone', 404);
      }
      if (path === '/auth/change-password' && opts?.method === 'POST') {
        if (pwdMode === 'validation') {
          pwdMode = 'server';
          throw new ApiError(ErrorCode.VALIDATION_FAILED, 'bad', 400, {
            issues: [{ path: 'newPassword' }],
          });
        }
        if (pwdMode === 'server') {
          pwdMode = 'ok';
          throw new Error('offline');
        }
        order.push('changePassword');
        return undefined;
      }
      throw new Error(`Unexpected call: ${path}`);
    });

    const onOpenChange = vi.fn();
    const { client } = renderDialog(onOpenChange);

    await waitFor(() => expect(screen.getByText(ui.auth.securitySessionsLoadError)).not.toBeNull());
    fireEvent.click(screen.getByRole('button', { name: ui.auth.securitySessionsRetry }));
    await waitFor(() => expect(screen.getByTestId('session-row-current')).not.toBeNull());

    // Оптимистичное удаление сессии ДО ответа сервера (I4) и откат после 500
    fireEvent.click(screen.getByRole('button', { name: ui.auth.securitySessionRevoke }));
    await waitFor(() => expect(screen.queryByText('Firefox · Linux')).toBeNull());
    pendingRevoke.reject?.(new ApiError(ErrorCode.INTERNAL_ERROR, 'boom', 500));
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(ui.auth.securitySessionRevokeError),
    );
    await waitFor(() => expect(screen.getByText('Firefox · Linux')).not.toBeNull());

    fireEvent.click(screen.getByRole('button', { name: ui.auth.securitySessionRevoke }));
    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith(ui.auth.securitySessionRevokedToast),
    );

    const passwordTab = screen.getByRole('tab', { name: ui.auth.securityTabPassword });
    fireEvent.mouseDown(passwordTab);
    fireEvent.click(passwordTab);

    const oldInput = await screen.findByLabelText(ui.auth.securityCurrentPasswordLabel);
    const newInput = screen.getByLabelText(ui.auth.securityNewPasswordLabel);
    const repeatInput = screen.getByLabelText(ui.auth.securityRepeatPasswordLabel);
    const submitBtn = screen.getByRole('button', { name: ui.auth.securityPasswordSubmit });

    fireEvent.change(oldInput, { target: { value: 'SamePass2026!A' } });
    fireEvent.change(newInput, { target: { value: 'SamePass2026!A' } });
    fireEvent.change(repeatInput, { target: { value: 'SamePass2026!A' } });
    fireEvent.click(submitBtn);
    expect(screen.getByRole('alert').textContent).toBe(ui.auth.securityPasswordSameError);

    fireEvent.change(newInput, { target: { value: 'NewStrong2026!A' } });
    fireEvent.change(repeatInput, { target: { value: 'OtherStrong2026!A' } });
    fireEvent.click(submitBtn);
    expect(screen.getByRole('alert').textContent).toBe(ui.employees.passwordMismatch);

    fireEvent.change(repeatInput, { target: { value: 'NewStrong2026!A' } });
    fireEvent.click(submitBtn);
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe(ui.employees.passwordInvalid),
    );

    fireEvent.click(submitBtn);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(ui.auth.fallbackError));

    order.length = 0;
    fireEvent.click(submitBtn);
    await waitFor(() => expect(tryRefresh).toHaveBeenCalledWith({ suppressAdminModeToast: true }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(order[0]).toBe('changePassword');
    expect(order[1]).toBe('tryRefresh');
    // Пароли не хранятся в MutationCache (только DELETE-мутации сессий, без oldPassword/newPassword)
    const serializedMutations = JSON.stringify(
      client
        .getMutationCache()
        .getAll()
        .map((m) => m.state.variables),
    );
    expect(serializedMutations).not.toContain('NewStrong2026!A');
    expect(serializedMutations).not.toContain('SamePass2026!A');
  });
});
