// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  initPreloadErrorReload,
  markChunkLoaded,
  reloadOnceOnChunkError,
  resetChunkReloadState,
  withBackgroundPreload,
} from './chunk-reload.js';

/**
 * Семантика одного reload'а при гибели чанков (#88 guard роутера, #1038 —
 * расширение глобальным слушателем `vite:preloadError`, W16-01):
 * - первый неуспех в документе ставит in-memory флаг + ключ в sessionStorage и зовёт reload;
 * - повторный вызов в том же документе не снимает ключ и не запускает цикл reload;
 * - при недоступном/переполненном sessionStorage reload не запускается;
 * - фоновый прогрев и hover-прелоад не триггерят глобальный reload на `vite:preloadError`.
 */
describe('chunk-reload: один reload на сессию', () => {
  beforeEach(() => {
    sessionStorage.clear();
    resetChunkReloadState();
  });

  afterEach(() => {
    sessionStorage.clear();
    resetChunkReloadState();
    vi.restoreAllMocks();
  });

  it('повторный вызов в том же документе не стирает флаг sessionStorage и не вызывает reload второй раз (W16-01)', () => {
    const reload = vi.fn();

    expect(reloadOnceOnChunkError(reload)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem('nodus-chunk-reload')).toBe('1');

    // Повторный вызов в том же тике (например, из pageLoader следом за vite:preloadError)
    // сохраняет флаг и возвращает true, не позволяя запустить бесконечный цикл.
    expect(reloadOnceOnChunkError(reload)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem('nodus-chunk-reload')).toBe('1');
  });

  it('после перезагрузки документа повторная ошибка снимает флаг и отдаёт false (даже при двойном вызове)', () => {
    const reload = vi.fn();

    expect(reloadOnceOnChunkError(reload)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);

    // Имитация новой загрузки документа: in-memory состояние сброшено, sessionStorage сохранён.
    resetChunkReloadState();
    // Первый вызов (vite:preloadError) снимает ключ и ставит reloadExhausted;
    // второй вызов (pageLoader.enter() в том же документе) тоже обязан вернуть false без цикла.
    expect(reloadOnceOnChunkError(reload)).toBe(false);
    expect(reloadOnceOnChunkError(reload)).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem('nodus-chunk-reload')).toBeNull();
  });

  it('успешная загрузка снимает флаг — следующий неуспех снова reload', () => {
    const reload = vi.fn();

    reloadOnceOnChunkError(reload);
    markChunkLoaded();
    expect(sessionStorage.getItem('nodus-chunk-reload')).toBeNull();

    expect(reloadOnceOnChunkError(reload)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('при недоступном/переполненном sessionStorage reload не запускается (W16-01)', () => {
    const reload = vi.fn();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError', 'QuotaExceededError');
    });

    expect(reloadOnceOnChunkError(reload)).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('слушатель vite:preloadError (#1038, W16-01)', () => {
  let unsubscribe: (() => void) | undefined;

  beforeEach(() => {
    sessionStorage.clear();
    resetChunkReloadState();
  });

  afterEach(() => {
    unsubscribe?.();
    unsubscribe = undefined;
    sessionStorage.clear();
    resetChunkReloadState();
  });

  it('первое событие запускает reload + preventDefault; повторное в новом документе не глушит ошибку', () => {
    const reload = vi.fn();
    unsubscribe = initPreloadErrorReload(reload);

    const first = new Event('vite:preloadError', { cancelable: true });
    window.dispatchEvent(first);
    expect(first.defaultPrevented).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);

    // Имитация повторного провала уже после перезагрузки документа:
    // reload не запускается и preventDefault НЕ вызывается (Vite пробросит исходную ошибку).
    resetChunkReloadState();
    const afterReload = new Event('vite:preloadError', { cancelable: true });
    window.dispatchEvent(afterReload);
    expect(afterReload.defaultPrevented).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('во время фонового прогрева/hover-прелоада vite:preloadError не перезагружает вкладку', async () => {
    const reload = vi.fn();
    unsubscribe = initPreloadErrorReload(reload);

    await withBackgroundPreload(async () => {
      const ev = new Event('vite:preloadError', { cancelable: true });
      window.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(false);
    });

    expect(reload).not.toHaveBeenCalled();
    expect(sessionStorage.getItem('nodus-chunk-reload')).toBeNull();
  });
});
