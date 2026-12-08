// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api/api-mock-config.js', () => ({
  getApiMockConfig: () => ({ enabled: false }),
}));
vi.mock('../desktop/desktop-bridge.js', () => ({
  isDesktopShell: () => false,
}));

import {
  refreshPwa,
  registerPwaServiceWorker,
  resetPwaServiceWorkerForTests,
} from './pwa-service-worker.js';

/** PWA-обновления (#1325): регистрация с обходом кэша, update при возврате
 *  в приложение и ручное обновление из мобильного меню. */

interface FakeSw {
  register: ReturnType<typeof vi.fn>;
  getRegistration: ReturnType<typeof vi.fn>;
  addEventListener: ReturnType<typeof vi.fn>;
  removeEventListener: ReturnType<typeof vi.fn>;
  listeners: Map<string, () => void>;
}

function installServiceWorker(reg: {
  update: ReturnType<typeof vi.fn>;
  waiting: { postMessage: ReturnType<typeof vi.fn> } | null;
  installing?: unknown;
}): FakeSw {
  const listeners = new Map<string, () => void>();
  const sw: FakeSw = {
    register: vi.fn(async () => reg),
    getRegistration: vi.fn(async () => reg),
    addEventListener: vi.fn((type: string, fn: () => void) => listeners.set(type, fn)),
    removeEventListener: vi.fn((type: string) => listeners.delete(type)),
    listeners,
  };
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: sw });
  return sw;
}

describe('pwa-service-worker (#1325)', () => {
  const reload = vi.fn();

  beforeEach(() => {
    vi.stubEnv('PROD', true);
    resetPwaServiceWorkerForTests();
    reload.mockReset();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...window.location, reload },
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    Reflect.deleteProperty(navigator, 'serviceWorker');
  });

  it('регистрирует /sw.js с updateViaCache: none и идемпотентна', async () => {
    const reg = { update: vi.fn(async () => undefined), waiting: null };
    const sw = installServiceWorker(reg);
    registerPwaServiceWorker();
    registerPwaServiceWorker();
    await Promise.resolve();
    expect(sw.register).toHaveBeenCalledTimes(1);
    expect(sw.register).toHaveBeenCalledWith('/sw.js', { scope: '/', updateViaCache: 'none' });
  });

  it('при document.readyState !== complete ждёт событие load и снимает слушатель при сбросе', async () => {
    const reg = { update: vi.fn(async () => undefined), waiting: null };
    const sw = installServiceWorker(reg);
    Object.defineProperty(document, 'readyState', { configurable: true, value: 'loading' });
    try {
      registerPwaServiceWorker();
      expect(sw.register).not.toHaveBeenCalled();
      resetPwaServiceWorkerForTests();
      window.dispatchEvent(new Event('load'));
      await Promise.resolve();
      expect(sw.register).not.toHaveBeenCalled();

      registerPwaServiceWorker();
      window.dispatchEvent(new Event('load'));
      await Promise.resolve();
      expect(sw.register).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(document, 'readyState', { configurable: true, value: 'complete' });
    }
  });

  it('ошибка регистрации SW не роняет приложение', async () => {
    const sw = installServiceWorker({ update: vi.fn(), waiting: null });
    sw.register.mockRejectedValueOnce(new Error('network'));
    registerPwaServiceWorker();
    window.dispatchEvent(new Event('load'));
    await Promise.resolve();
    await Promise.resolve();
    expect(reload).not.toHaveBeenCalled();
  });

  it('при возврате в приложение обновляет SW не чаще раза в 5 минут', async () => {
    const reg = { update: vi.fn(async () => undefined), waiting: null };
    installServiceWorker(reg);
    registerPwaServiceWorker();
    window.dispatchEvent(new Event('load'));
    await Promise.resolve();

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    await Promise.resolve();
    expect(reg.update).toHaveBeenCalledTimes(1);

    document.dispatchEvent(new Event('visibilitychange'));
    await Promise.resolve();
    expect(reg.update).toHaveBeenCalledTimes(1);
  });

  it('ручное обновление проверяет SW и перезагружает страницу (#1325)', async () => {
    vi.useFakeTimers();
    try {
      const waiting = { postMessage: vi.fn() };
      const reg = { update: vi.fn(async () => undefined), waiting };
      installServiceWorker(reg);
      const done = refreshPwa();
      await vi.advanceTimersByTimeAsync(3_000);
      await done;
      expect(reg.update).toHaveBeenCalledTimes(1);
      expect(waiting.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('нет нового воркера — перезагрузка сразу, без ожидания активации', async () => {
    const reg = { update: vi.fn(async () => undefined), waiting: null, installing: null };
    installServiceWorker(reg);
    await refreshPwa();
    expect(reg.update).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('ошибка getRegistration — обычная перезагрузка', async () => {
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        getRegistration: vi.fn(async () => {
          throw new Error('denied');
        }),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
    await refreshPwa();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('без SW ручное обновление просто перезагружает страницу', async () => {
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        getRegistration: vi.fn(async () => null),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
    await refreshPwa();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
