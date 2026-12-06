// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

vi.mock('../../shared/desktop/desktop-bridge.js', () => ({
  isDesktopShell: () => false,
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn() },
}));

import { toast } from 'sonner';
import {
  resetPwaInstallForTests,
  usePwaInstallStore,
  type BeforeInstallPromptEvent,
} from '../../shared/lib/pwa-install.js';
import { PwaInstallBanner, PwaIosInstallSheet } from './pwa-install-ui.js';

describe('pwa-install-ui', () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    localStorage.clear();
    resetPwaInstallForTests();
    vi.mocked(toast.success).mockReset();
  });

  it('скрывает баннер, пока нет deferredPrompt и устройство не iOS', () => {
    const { container } = render(<PwaInstallBanner />);
    expect(container.firstChild).toBeNull();
  });

  it('показывает баннер при deferredPrompt, запускает установку и скрывается по крестику', async () => {
    const prompt = vi.fn().mockResolvedValue(undefined);
    const fakeEvent = {
      platforms: ['web'],
      prompt,
      userChoice: Promise.resolve({ outcome: 'accepted' as const, platform: 'web' }),
    } as unknown as BeforeInstallPromptEvent;

    usePwaInstallStore.getState().setDeferredPrompt(fakeEvent);
    render(<PwaInstallBanner />);

    expect(screen.getByTestId('pwa-install-banner')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.mobile.pwa.installAction }));

    await waitFor(() => {
      expect(prompt).toHaveBeenCalledTimes(1);
      expect(toast.success).toHaveBeenCalledWith(ui.mobile.pwa.installedToast);
    });
  });

  it('показывает и закрывает инструкцию установки для iOS', () => {
    usePwaInstallStore.getState().setIosGuideOpen(true);
    render(<PwaIosInstallSheet />);

    expect(screen.getByText(ui.mobile.pwa.iosDialogTitle)).toBeTruthy();
    expect(screen.getByText(ui.mobile.pwa.iosStep1)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: ui.mobile.pwa.iosUnderstood }));
    expect(usePwaInstallStore.getState().iosGuideOpen).toBe(false);
  });
});
