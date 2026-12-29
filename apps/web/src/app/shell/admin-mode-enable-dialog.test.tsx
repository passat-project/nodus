// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode, errorMessages, ui } from '@nodus/contracts';

import { ApiError } from '../../shared/api-client.js';
import { useAuthStore } from '../../shared/auth-store.js';
import { AdminModeEnableDialog } from './admin-mode-enable-dialog.js';

describe('AdminModeEnableDialog (#2018)', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    useAuthStore.setState({ status: 'anonymous', accessToken: null, user: null });
  });

  it('отправляет пароль, переключает видимость символов и закрывается при успехе', async () => {
    const enableAdminMode = vi.fn(async () => undefined);
    const onOpenChange = vi.fn();
    useAuthStore.setState({ enableAdminMode });

    render(<AdminModeEnableDialog open onOpenChange={onOpenChange} />);
    const input = screen.getByLabelText(ui.auth.adminModePasswordLabel) as HTMLInputElement;
    expect(input.type).toBe('password');

    fireEvent.click(screen.getByRole('button', { name: ui.auth.showPassword }));
    expect(input.type).toBe('text');

    fireEvent.change(input, { target: { value: 'StrongPass1!' } });
    fireEvent.click(screen.getByRole('button', { name: ui.auth.adminModeEnableSubmit }));

    await waitFor(() => expect(enableAdminMode).toHaveBeenCalledWith('StrongPass1!'));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it('показывает локализованные inline-ошибки для 401/403/fallback и закрывается по «Отмена»', async () => {
    const onOpenChange = vi.fn();
    const enableAdminMode = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(ErrorCode.AUTH_INVALID_CREDENTIALS, 'bad', 401))
      .mockRejectedValueOnce(new ApiError(ErrorCode.AUTH_ADMIN_MODE_NETWORK_DENIED, 'cidr', 403))
      .mockRejectedValueOnce(new Error('network down'));
    useAuthStore.setState({ enableAdminMode });

    render(<AdminModeEnableDialog open onOpenChange={onOpenChange} />);
    const input = screen.getByLabelText(ui.auth.adminModePasswordLabel);
    const submit = screen.getByRole('button', { name: ui.auth.adminModeEnableSubmit });

    fireEvent.change(input, { target: { value: 'bad1' } });
    fireEvent.click(submit);
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(ui.auth.adminModeInvalidPassword),
    );

    fireEvent.change(input, { target: { value: 'bad2' } });
    fireEvent.click(submit);
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(
        errorMessages[ErrorCode.AUTH_ADMIN_MODE_NETWORK_DENIED],
      ),
    );

    fireEvent.change(input, { target: { value: 'bad3' } });
    fireEvent.click(submit);
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(ui.auth.fallbackError),
    );

    fireEvent.click(screen.getByRole('button', { name: ui.common.cancel }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
