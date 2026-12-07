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
    document.documentElement.style.removeProperty('--shell-keyboard-inset');
    document.documentElement.style.removeProperty('--visual-viewport-height');
    delete document.documentElement.dataset.keyboardOpen;
    delete document.documentElement.dataset.mobileShell;
    document.body.innerHTML = '';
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

  it('определяет открытую клавиатуру через VirtualKeyboard API (overlaysContent) на Chromium Android', () => {
    const state = computeKeyboardState({
      layoutHeight: 844,
      visualHeight: 844,
      visualOffsetTop: 0,
      visualScale: 1,
      baselineHeight: 844,
      editableFocused: true,
      virtualKeyboardHeight: 330,
    });
    expect(state).toEqual({ insetPx: 330, open: true });
  });

  it('определяет открытую клавиатуру в режиме resizes-visual (Android Chrome и iOS Safari)', () => {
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

  it('определяет открытую клавиатуру и в сторонних WebView, сжимающих layout viewport', () => {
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

  it('единообразно выставляет CSS-переменные, data-mobile-shell и data-keyboard-open и очищает их при размонтировании', () => {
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

    const hook = renderHook(() => useVisualViewportKeyboard(true));
    expect(document.documentElement.dataset.mobileShell).toBe('true');
    expect(document.documentElement.style.getPropertyValue('--keyboard-inset')).toBe('0px');
    expect(document.documentElement.style.getPropertyValue('--visual-viewport-height')).toBe(
      '844px',
    );
    expect(document.documentElement.dataset.keyboardOpen).toBeUndefined();

    act(() => {
      mockVv.height = 510;
      for (const cb of listeners.get('resize') ?? []) cb();
    });
    expect(document.documentElement.style.getPropertyValue('--keyboard-inset')).toBe('334px');
    // Фокус не в шторке — клавиатура относится к оболочке (композер чата).
    expect(document.documentElement.style.getPropertyValue('--shell-keyboard-inset')).toBe('334px');
    expect(document.documentElement.style.getPropertyValue('--visual-viewport-height')).toBe(
      '510px',
    );
    expect(document.documentElement.dataset.keyboardOpen).toBe('true');

    act(() => {
      mockVv.height = 844;
      for (const cb of listeners.get('resize') ?? []) cb();
    });
    expect(document.documentElement.style.getPropertyValue('--keyboard-inset')).toBe('0px');
    expect(document.documentElement.dataset.keyboardOpen).toBeUndefined();

    hook.unmount();
    expect(document.documentElement.style.getPropertyValue('--keyboard-inset')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--visual-viewport-height')).toBe('');
    expect(document.documentElement.dataset.keyboardOpen).toBeUndefined();
    expect(document.documentElement.dataset.mobileShell).toBeUndefined();
  });

  it('повторный тап по уже активному полю (клавиатуру свернули «Назад») снова берёт шторку под контроль', () => {
    const listeners = new Map<string, Set<() => void>>();
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: {
        height: 800,
        offsetTop: 0,
        scale: 1,
        addEventListener: (type: string, cb: () => void) => {
          if (!listeners.has(type)) listeners.set(type, new Set());
          listeners.get(type)!.add(cb);
        },
        removeEventListener: (type: string, cb: () => void) => listeners.get(type)?.delete(cb),
      },
    });
    Object.defineProperty(document.documentElement, 'clientHeight', {
      configurable: true,
      value: 800,
    });
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0);
      return 1;
    });

    const sheet = document.createElement('div');
    sheet.setAttribute('data-mobile-form', '');
    Object.defineProperty(sheet, 'offsetTop', { configurable: true, value: 560 });
    Object.defineProperty(sheet, 'offsetHeight', { configurable: true, value: 240 });
    const input = document.createElement('input');
    sheet.appendChild(input);
    document.body.appendChild(sheet);
    // Поле уже в фокусе, клавиатура свёрнута — focusin при тапе не придёт.
    input.focus();

    const hook = renderHook(() => useVisualViewportKeyboard(true));
    expect(sheet.style.getPropertyValue('translate')).toBe('');

    act(() => {
      input.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    // Шторка прибита по верху и сразу едет над ожидаемой клавиатурой — браузер её не дёргает.
    expect(sheet.style.getPropertyValue('top')).toBe('560px');
    expect(sheet.style.getPropertyValue('translate')).toBe('0 -352px');

    hook.unmount();
    expect(sheet.style.getPropertyValue('top')).toBe('');
  });
});
