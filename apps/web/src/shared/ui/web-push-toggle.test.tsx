// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import * as webPush from '../lib/web-push.js';
import { WebPushToggle } from './web-push-toggle.js';

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

describe('WebPushToggle', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(webPush, 'listWebPushSubscriptions').mockResolvedValue([]);
    Object.defineProperty(window, 'Notification', {
      configurable: true,
      value: { permission: 'default' },
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('не рендерится, если Web Push выключен на сервере', async () => {
    vi.spyOn(webPush, 'getWebPushSupport').mockReturnValue('supported');
    vi.spyOn(webPush, 'fetchWebPushConfig').mockResolvedValue({ enabled: false, publicKey: null });
    vi.spyOn(webPush, 'getCurrentPushSubscription').mockResolvedValue(null);

    const { container } = render(<WebPushToggle variant="menuRow" />);
    await waitFor(() => expect(webPush.fetchWebPushConfig).toHaveBeenCalled());
    expect(container.innerHTML).toBe('');
  });

  it('показывает подсказку установки PWA на iOS и блокирует тумблер', async () => {
    vi.spyOn(webPush, 'getWebPushSupport').mockReturnValue('ios-needs-install');
    vi.spyOn(webPush, 'fetchWebPushConfig').mockResolvedValue({ enabled: true, publicKey: 'BPub' });
    vi.spyOn(webPush, 'getCurrentPushSubscription').mockResolvedValue(null);

    render(<WebPushToggle variant="menuRow" />);
    expect(await screen.findByText(ui.mobile.push.hintIosInstall)).toBeTruthy();
    expect((screen.getByRole('switch') as HTMLButtonElement).disabled).toBe(true);
  });

  it('включает и отключает подписку по клику пользователя в compact-варианте', async () => {
    vi.spyOn(webPush, 'getWebPushSupport').mockReturnValue('supported');
    vi.spyOn(webPush, 'fetchWebPushConfig').mockResolvedValue({ enabled: true, publicKey: 'BPub' });
    vi.spyOn(webPush, 'getCurrentPushSubscription').mockResolvedValue(null);
    const enableSpy = vi.spyOn(webPush, 'enableWebPush').mockResolvedValue('enabled');
    const disableSpy = vi.spyOn(webPush, 'disableWebPush').mockResolvedValue();

    render(<WebPushToggle variant="compact" />);
    const toggle = await screen.findByRole('switch', { name: ui.mobile.push.title });
    expect(toggle.getAttribute('aria-checked')).toBe('false');

    fireEvent.click(toggle);
    await waitFor(() => expect(enableSpy).toHaveBeenCalled());
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));

    fireEvent.click(toggle);
    await waitFor(() => expect(disableSpy).toHaveBeenCalled());
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
  });

  it('обрабатывает отказ разрешения и сетевую ошибку без зависания', async () => {
    vi.spyOn(webPush, 'getWebPushSupport').mockReturnValue('supported');
    vi.spyOn(webPush, 'fetchWebPushConfig').mockResolvedValue({ enabled: true, publicKey: 'BPub' });
    vi.spyOn(webPush, 'getCurrentPushSubscription').mockResolvedValue(null);
    const enableSpy = vi
      .spyOn(webPush, 'enableWebPush')
      .mockResolvedValueOnce('denied')
      .mockRejectedValueOnce(new Error('network'));

    render(<WebPushToggle variant="menuRow" />);
    const toggle = await screen.findByRole('switch');

    fireEvent.click(toggle);
    await waitFor(() => expect(enableSpy).toHaveBeenCalledTimes(1));
    expect(toggle.getAttribute('aria-checked')).toBe('false');

    fireEvent.click(toggle);
    await waitFor(() => expect(enableSpy).toHaveBeenCalledTimes(2));
    expect(toggle.getAttribute('aria-checked')).toBe('false');
  });

  it('блокирует тумблер, если браузер запретил уведомления', async () => {
    Object.defineProperty(window, 'Notification', {
      configurable: true,
      value: { permission: 'denied' },
    });
    vi.spyOn(webPush, 'getWebPushSupport').mockReturnValue('supported');
    vi.spyOn(webPush, 'fetchWebPushConfig').mockResolvedValue({ enabled: true, publicKey: 'BPub' });
    vi.spyOn(webPush, 'getCurrentPushSubscription').mockResolvedValue(null);

    render(<WebPushToggle variant="compact" />);
    expect(await screen.findByText(ui.mobile.push.hintDenied)).toBeTruthy();
    expect((screen.getByRole('switch') as HTMLButtonElement).disabled).toBe(true);
  });

  it('показывает список подключённых устройств и позволяет удалённо отозвать устройство', async () => {
    vi.spyOn(webPush, 'getWebPushSupport').mockReturnValue('supported');
    vi.spyOn(webPush, 'fetchWebPushConfig').mockResolvedValue({ enabled: true, publicKey: 'BPub' });
    vi.spyOn(webPush, 'getCurrentPushSubscription').mockResolvedValue(null);
    vi.spyOn(webPush, 'listWebPushSubscriptions').mockResolvedValue([
      {
        id: '11111111-1111-4111-8111-111111111111',
        userAgent: 'iPhone · Safari',
        createdAt: '2026-12-07T10:00:00.000Z',
        updatedAt: '2026-12-07T10:00:00.000Z',
      },
      {
        id: '22222222-2222-4222-8222-222222222222',
        userAgent: null,
        createdAt: '2026-12-07T11:00:00.000Z',
        updatedAt: '2026-12-07T11:00:00.000Z',
      },
    ]);
    const revokeSpy = vi.spyOn(webPush, 'revokeWebPushSubscription').mockResolvedValue();

    render(<WebPushToggle variant="menuRow" />);
    expect(await screen.findByText(ui.mobile.push.devicesTitle)).toBeTruthy();
    expect(screen.getByText('iPhone · Safari')).toBeTruthy();
    expect(screen.getByText(ui.mobile.push.deviceUnnamed)).toBeTruthy();

    fireEvent.click(
      screen.getByRole('button', {
        name: `${ui.mobile.push.revokeDevice}: iPhone · Safari`,
      }),
    );

    await waitFor(() =>
      expect(revokeSpy).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111'),
    );
    await waitFor(() => expect(screen.queryByText('iPhone · Safari')).toBeNull());
    expect(screen.getByText(ui.mobile.push.deviceUnnamed)).toBeTruthy();
  });

  it('отзыв текущего устройства снимает локальную подписку даже при наличии других устройств (W16-24)', async () => {
    const currentId = '11111111-1111-4111-8111-111111111111';
    const otherId = '22222222-2222-4222-8222-222222222222';
    vi.spyOn(webPush, 'getWebPushSupport').mockReturnValue('supported');
    vi.spyOn(webPush, 'fetchWebPushConfig').mockResolvedValue({ enabled: true, publicKey: 'BPub' });
    vi.spyOn(webPush, 'getCurrentPushSubscription').mockResolvedValue({
      endpoint: 'https://fcm.googleapis.com/fcm/send/this-pc',
    } as PushSubscription);
    vi.spyOn(webPush, 'getRememberedSubscriptionId').mockReturnValue(currentId);
    vi.spyOn(webPush, 'listWebPushSubscriptions').mockResolvedValue([
      {
        id: currentId,
        userAgent: 'Windows · Chrome',
        createdAt: '2026-12-07T10:00:00.000Z',
        updatedAt: '2026-12-07T10:00:00.000Z',
      },
      {
        id: otherId,
        userAgent: 'iPhone · Safari',
        createdAt: '2026-12-07T11:00:00.000Z',
        updatedAt: '2026-12-07T11:00:00.000Z',
      },
    ]);
    const revokeSpy = vi.spyOn(webPush, 'revokeWebPushSubscription').mockResolvedValue();
    const unsubSpy = vi.spyOn(webPush, 'unsubscribeLocalWebPush').mockResolvedValue();

    render(<WebPushToggle variant="compact" />);
    const toggle = await screen.findByRole('switch', { name: ui.mobile.push.title });
    expect(toggle.getAttribute('aria-checked')).toBe('true');

    fireEvent.click(
      screen.getByRole('button', { name: `${ui.mobile.push.revokeDevice}: Windows · Chrome` }),
    );

    await waitFor(() => expect(revokeSpy).toHaveBeenCalledWith(currentId));
    await waitFor(() => expect(unsubSpy).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
  });
});
