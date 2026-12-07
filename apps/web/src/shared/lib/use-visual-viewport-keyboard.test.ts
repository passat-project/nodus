// @vitest-environment jsdom
import { renderHook, act } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  computeKeyboardState,
  isEditableElement,
  useVisualViewportKeyboard,
} from './use-visual-viewport-keyboard.js';

describe('use-visual-viewport-keyboard', () => {
  afterEach(() => {
    document.documentElement.style.removeProperty('--keyboard-inset');
    document.documentElement.style.removeProperty('--visual-viewport-height');
    delete document.documentElement.dataset.keyboardOpen;
    vi.restoreAllMocks();
  });

  it('распознаёт текстовые поля ввода и игнорирует readonly/чекбоксы', () => {
    const textInput = document.createElement('input');
    textInput.type = 'text';
    expect(isEditableElement(textInput)).toBe(true);

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    expect(isEditableElement(checkbox)).toBe(false);

    const readonlyInput = document.createElement('input');
    readonlyInput.readOnly = true;
    expect(isEditableElement(readonlyInput)).toBe(false);

    const textarea = document.createElement('textarea');
    expect(isEditableElement(textarea)).toBe(true);

    const div = document.createElement('div');
    expect(isEditableElement(div)).toBe(false);
  });

  it('определяет открытую клавиатуру iOS Safari (overlay inset > 80px)', () => {
    const state = computeKeyboardState({
      layoutHeight: 844,
      visualHeight: 520,
      visualOffsetTop: 0,
      visualScale: 1,
      baselineHeight: 844,
      editableFocused: true,
    });
    expect(state).toEqual({ insetPx: 324, open: true });
  });

  it('определяет открытую клавиатуру Android (resizes-content при фокусе в поле)', () => {
    const state = computeKeyboardState({
      layoutHeight: 500,
      visualHeight: 500,
      visualOffsetTop: 0,
      visualScale: 1,
      baselineHeight: 800,
      editableFocused: true,
    });
    expect(state).toEqual({ insetPx: 0, open: true });
  });

  it('игнорирует pinch-zoom (scale > 1.01) и малые изменения высоты адресной строки', () => {
    expect(
      computeKeyboardState({
        layoutHeight: 844,
        visualHeight: 400,
        visualOffsetTop: 0,
        visualScale: 1.5,
        baselineHeight: 844,
        editableFocused: true,
      }),
    ).toEqual({ insetPx: 0, open: false });

    expect(
      computeKeyboardState({
        layoutHeight: 844,
        visualHeight: 790,
        visualOffsetTop: 0,
        visualScale: 1,
        baselineHeight: 844,
        editableFocused: false,
      }),
    ).toEqual({ insetPx: 0, open: false });
  });

  it('на Android (resizes-content) держит --keyboard-inset = 0px даже на промежуточных кадрах без дёрганья', () => {
    const state = computeKeyboardState({
      layoutHeight: 800,
      visualHeight: 500,
      visualOffsetTop: 0,
      visualScale: 1,
      baselineHeight: 800,
      editableFocused: true,
      overlayKeyboard: false,
    });
    expect(state).toEqual({ insetPx: 0, open: true });
  });

  it('выставляет CSS-переменные и data-keyboard-open на iOS Safari и Android и очищает при размонтировании', () => {
    const listeners = new Map<string, Set<() => void>>();
    const mockVv = {
      height: 844,
      offsetTop: 0,
      scale: 1,
      addEventListener: vi.fn((type: string, cb: () => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(cb);
      }),
      removeEventListener: vi.fn((type: string, cb: () => void) => {
        listeners.get(type)?.delete(cb);
      }),
    };
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: mockVv,
    });
    Object.defineProperty(document.documentElement, 'clientHeight', {
      configurable: true,
      value: 844,
    });
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0);
      return 1;
    });

    // Режим Android (default UA jsdom): --keyboard-inset остаётся 0px (без скачка шторки).
    const androidHook = renderHook(() => useVisualViewportKeyboard(true));
    expect(document.documentElement.style.getPropertyValue('--keyboard-inset')).toBe('0px');
    expect(document.documentElement.dataset.keyboardOpen).toBeUndefined();

    act(() => {
      mockVv.height = 510;
      for (const cb of listeners.get('resize') ?? []) cb();
    });
    expect(document.documentElement.style.getPropertyValue('--keyboard-inset')).toBe('0px');
    expect(document.documentElement.dataset.keyboardOpen).toBe('true');
    androidHook.unmount();

    // Режим iOS Safari: выставляется точный --keyboard-inset и --visual-viewport-height.
    const uaSpy = vi
      .spyOn(window.navigator, 'userAgent', 'get')
      .mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)');
    mockVv.height = 844;
    const iosHook = renderHook(() => useVisualViewportKeyboard(true));
    act(() => {
      mockVv.height = 510;
      for (const cb of listeners.get('resize') ?? []) cb();
    });
    expect(document.documentElement.style.getPropertyValue('--keyboard-inset')).toBe('334px');
    expect(document.documentElement.style.getPropertyValue('--visual-viewport-height')).toBe(
      '510px',
    );
    expect(document.documentElement.dataset.keyboardOpen).toBe('true');

    iosHook.unmount();
    uaSpy.mockRestore();
    expect(document.documentElement.style.getPropertyValue('--keyboard-inset')).toBe('');
    expect(document.documentElement.dataset.keyboardOpen).toBeUndefined();
  });
});
