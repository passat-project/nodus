// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useNotificationDetailStore } from '../../features/notifications/model/detail-store.js';
import { NotificationsCenterHost } from './app-shell-aux.js';

vi.mock('../../features/notifications/components/notifications-center-dialog.js', () => ({
  NotificationsCenterDialog: () => {
    const open = useNotificationDetailStore((s) => s.centerOpen);
    return <div data-testid="lazy-notifications-dialog" data-open={String(open)} />;
  },
}));

describe('NotificationsCenterHost (#1967): ленивая загрузка Центра уведомлений', () => {
  afterEach(() => {
    cleanup();
    useNotificationDetailStore.getState().reset();
  });

  it('не монтирует диалог до первого открытия, монтирует при openCenter и сохраняет при закрытии', async () => {
    render(<NotificationsCenterHost />);
    expect(screen.queryByTestId('lazy-notifications-dialog')).toBeNull();

    act(() => {
      useNotificationDetailStore.getState().openCenter();
    });
    const dialog = await screen.findByTestId('lazy-notifications-dialog');
    expect(dialog.getAttribute('data-open')).toBe('true');

    act(() => {
      useNotificationDetailStore.getState().closeCenter();
    });
    expect(screen.getByTestId('lazy-notifications-dialog').getAttribute('data-open')).toBe('false');
  });
});
