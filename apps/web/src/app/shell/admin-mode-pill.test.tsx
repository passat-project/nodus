// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { useAuthStore } from '../../shared/auth-store.js';
import { AdminModePill, formatAdminModeRemaining } from './admin-mode-pill.js';

describe('AdminModePill (#2018)', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    useAuthStore.setState({ status: 'anonymous', accessToken: null, user: null });
  });

  it('форматирует остаток времени: минуты > 5 мин и M:SS при ≤ 5 мин', () => {
    expect(formatAdminModeRemaining(45 * 60 * 1000)).toBe(`45 ${ui.auth.adminModePillMinUnit}`);
    expect(formatAdminModeRemaining(4 * 60 * 1000 + 5 * 1000)).toBe('4:05');
    expect(formatAdminModeRemaining(0)).toBe('0:00');
  });

  it('скрыта вне режима администратора и рендерит таймер + кнопку выхода в активном режиме', () => {
    useAuthStore.setState({
      status: 'authenticated',
      accessToken: 'tok',
      user: {
        id: 'u1',
        email: 'admin@nodus.by',
        displayName: 'Админ',
        permissions: [],
        canElevateAdmin: true,
        adminModeUntil: null,
      },
    });
    const { rerender } = render(<AdminModePill surface="shell" />);
    expect(screen.queryByTestId('admin-mode-pill')).toBeNull();

    const disableAdminMode = vi.fn(async () => undefined);
    useAuthStore.setState({
      status: 'authenticated',
      accessToken: 'tok-adm',
      user: {
        id: 'u1',
        email: 'admin@nodus.by',
        displayName: 'Админ',
        permissions: ['core.admin'],
        canElevateAdmin: true,
        adminModeUntil: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
        adminSupervision: true,
      },
      disableAdminMode,
    });
    rerender(<AdminModePill surface="shell" />);
    const pill = screen.getByTestId('admin-mode-pill');
    expect(pill.getAttribute('data-admin-supervision')).toBe('true');
    expect(pill.textContent).toContain(ui.auth.adminModePillLabel);

    fireEvent.click(screen.getByRole('button', { name: ui.auth.adminModePillExit }));
    expect(disableAdminMode).toHaveBeenCalledTimes(1);
  });

  it('при обнулении локального таймера вызывает handleAdminModeExpired()', () => {
    vi.useFakeTimers();
    const now = new Date('2026-12-29T12:00:00.000Z');
    vi.setSystemTime(now);
    const handleAdminModeExpired = vi.fn(async () => true);

    useAuthStore.setState({
      status: 'authenticated',
      accessToken: 'tok-adm',
      user: {
        id: 'u1',
        email: 'admin@nodus.by',
        displayName: 'Админ',
        permissions: ['core.admin'],
        canElevateAdmin: true,
        adminModeUntil: new Date(now.getTime() + 2000).toISOString(),
        adminSupervision: false,
      },
      handleAdminModeExpired,
    });

    render(<AdminModePill surface="topbar" />);
    expect(screen.getByTestId('admin-mode-pill').getAttribute('data-admin-ending')).toBe('true');

    vi.advanceTimersByTime(2500);
    expect(handleAdminModeExpired).toHaveBeenCalledTimes(1);
  });
});
