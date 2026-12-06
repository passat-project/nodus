// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { useSearchStore } from '../../features/search/model/search-store.js';
import { isSearchShortcutEvent, useSearchShortcut } from './use-search-shortcut.js';

beforeEach(() => {
  useSearchStore.setState({ open: false, query: '' });
});

afterEach(() => {
  useSearchStore.setState({ open: false, query: '' });
});

/** Отправляет синтетическое `keydown` на `window` и возвращает, вызван ли `preventDefault`. */
function pressKey(init: KeyboardEventInit): boolean {
  const event = new KeyboardEvent('keydown', { cancelable: true, ...init });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

/**
 * Тесты глобального хоткея `Ctrl+K` / `Cmd+K` (#952, #1264, M4/M6):
 * латиница, русская раскладка (`code: 'KeyK', key: 'л'`), `Cmd+K` и строгое отсечение
 * `Ctrl+Shift+K`, `AltGr` (`ctrlKey + altKey`), `repeat` и IME (`isComposing`).
 */
describe('useSearchShortcut — глобальный хоткей Ctrl+K (#1264)', () => {
  it('открывает и закрывает поиск по Ctrl+K, Cmd+K и русской раскладке Ctrl+Л', () => {
    const { unmount } = renderHook(() => useSearchShortcut());

    expect(pressKey({ key: 'k', code: 'KeyK', ctrlKey: true })).toBe(true);
    expect(useSearchStore.getState().open).toBe(true);

    // Русская раскладка: физическая клавиша KeyK, символ «л».
    expect(pressKey({ key: 'л', code: 'KeyK', ctrlKey: true })).toBe(true);
    expect(useSearchStore.getState().open).toBe(false);

    // macOS Cmd+K.
    expect(pressKey({ key: 'k', code: 'KeyK', metaKey: true })).toBe(true);
    expect(useSearchStore.getState().open).toBe(true);

    unmount();
  });

  it('отсекает Ctrl+Shift+K, AltGr (ctrl+alt), автоповтор (repeat) и IME (isComposing)', () => {
    const { unmount } = renderHook(() => useSearchShortcut());

    expect(pressKey({ key: 'K', code: 'KeyK', ctrlKey: true, shiftKey: true })).toBe(false);
    expect(useSearchStore.getState().open).toBe(false);

    // AltGr на Windows/Linux приходит как ctrlKey + altKey.
    expect(pressKey({ key: 'k', code: 'KeyK', ctrlKey: true, altKey: true })).toBe(false);
    expect(useSearchStore.getState().open).toBe(false);

    // Зажатая клавиша (repeat) не должна мерцать открытием/закрытием.
    expect(pressKey({ key: 'k', code: 'KeyK', ctrlKey: true, repeat: true })).toBe(false);
    expect(useSearchStore.getState().open).toBe(false);

    // Ввод через IME (isComposing) не перехватывается.
    const composing = new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true });
    Object.defineProperty(composing, 'isComposing', { value: true });
    expect(isSearchShortcutEvent(composing)).toBe(false);
    window.dispatchEvent(composing);
    expect(useSearchStore.getState().open).toBe(false);

    unmount();
  });
});
