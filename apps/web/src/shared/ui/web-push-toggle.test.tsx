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
});
