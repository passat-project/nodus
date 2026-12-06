// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockIsDesktopShell = vi.fn(() => false);

vi.mock('../desktop/desktop-bridge.js', () => ({
  isDesktopShell: () => mockIsDesktopShell(),
}));

import {
  initPwaInstallListeners,
  isIosDevice,
  isStandalonePwa,
  resetPwaInstallForTests,
  usePwaInstallStore,
  type BeforeInstallPromptEvent,
} from './pwa-install.js';

describe('pwa-install', () => {
  const originalUserAgent = navigator.userAgent;

  beforeEach(() => {
    mockIsDesktopShell.mockReturnValue(false);
    localStorage.clear();
    resetPwaInstallForTests();
  });

  afterEach(() => {
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: originalUserAgent,
    });
    Object.defineProperty(navigator, 'standalone', {
      configurable: true,
      value: undefined,
    });
    vi.restoreAllMocks();
  });

  it('определяет режим standalone через navigator.standalone (приоритет для iOS)', () => {
    Object.defineProperty(navigator, 'standalone', { configurable: true, value: true });
    expect(isStandalonePwa()).toBe(true);
  });

  it('определяет iOS по User-Agent', () => {
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',
    });
    expect(isIosDevice()).toBe(true);
  });

  it('перехватывает beforeinstallprompt, вызывает prompt() и отмечает установку', async () => {
    initPwaInstallListeners();

    const prompt = vi.fn().mockResolvedValue(undefined);
    const event = new Event('beforeinstallprompt', {
      cancelable: true,
    }) as BeforeInstallPromptEvent;
    Object.assign(event, {
      platforms: ['web'],
      prompt,
      userChoice: Promise.resolve({ outcome: 'accepted' as const, platform: 'web' }),
    });

    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(usePwaInstallStore.getState().deferredPrompt).toBe(event);

    const outcome = await usePwaInstallStore.getState().triggerInstall();
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(outcome).toBe('accepted');
    expect(usePwaInstallStore.getState().installed).toBe(true);
    expect(usePwaInstallStore.getState().deferredPrompt).toBeNull();
  });

  it('открывает инструкцию iOS при отсутствии deferredPrompt на iPhone', async () => {
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',
    });
    const outcome = await usePwaInstallStore.getState().triggerInstall();
    expect(outcome).toBe('ios-guide');
    expect(usePwaInstallStore.getState().iosGuideOpen).toBe(true);
  });

  it('сохраняет скрытие баннера в localStorage и сбрасывает промпт на appinstalled', () => {
    initPwaInstallListeners();
    usePwaInstallStore.getState().dismissBanner();
    expect(usePwaInstallStore.getState().bannerDismissed).toBe(true);
    expect(localStorage.getItem('nodus-pwa-install-dismissed-v1')).toBeTruthy();

    window.dispatchEvent(new Event('appinstalled'));
    expect(usePwaInstallStore.getState().installed).toBe(true);
  });
});
