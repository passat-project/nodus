import { useEffect } from 'react';

/** Порог разницы layout vs visual viewport, отличающий клавиатуру от панелей браузера (iOS Safari). */
const KEYBOARD_INSET_THRESHOLD_PX = 80;

/** Порог сжатия visualViewport для Android с `interactive-widget=resizes-content`. */
const RESIZES_CONTENT_THRESHOLD_PX = 120;

/** Порог pinch-zoom, при котором маленький visualViewport — это зум, а не клавиатура. */
const PINCH_ZOOM_THRESHOLD = 1.01;

/**
 * Проверяет, находится ли фокус сейчас в текстовом поле ввода.
 */
export function isEditableElement(el: Element | null): boolean {
  if (!el || !(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === 'TEXTAREA') return !(el as HTMLTextAreaElement).readOnly;
  if (tag === 'INPUT') {
    const input = el as HTMLInputElement;
    if (input.readOnly || input.disabled) return false;
    const nonTextTypes = new Set([
      'button',
      'checkbox',
      'color',
      'file',
      'hidden',
      'image',
      'radio',
      'range',
      'reset',
      'submit',
    ]);
    return !nonTextTypes.has(input.type);
  }
  return false;
}

/**
 * Вычисляет геометрию экранной клавиатуры кросс-платформенно:
 * - iOS Safari (игнорирует `interactive-widget=resizes-content`): клавиатура
 *   перекрывает layout viewport → `inset = clientHeight - vv.height - vv.offsetTop > 80`.
 * - Android Chrome/Firefox с `resizes-content`: layout viewport сжимается сам
 *   (`inset === 0`), поэтому дополнительно отслеживаем падение `vv.height`
 *   относительно базовой высоты в текущей ориентации при активном поле ввода.
 */
export function computeKeyboardState(params: {
  layoutHeight: number;
  visualHeight: number;
  visualOffsetTop: number;
  visualScale: number;
  baselineHeight: number;
  editableFocused: boolean;
}): { insetPx: number; open: boolean } {
  const {
    layoutHeight,
    visualHeight,
    visualOffsetTop,
    visualScale,
    baselineHeight,
    editableFocused,
  } = params;
  // При pinch-zoom уменьшение visualViewport не означает появление клавиатуры.
  if (visualScale > PINCH_ZOOM_THRESHOLD) {
    return { insetPx: 0, open: false };
  }
  const rawInset = Math.max(0, Math.round(layoutHeight - visualHeight - visualOffsetTop));
  const iosOverlayOpen = rawInset > KEYBOARD_INSET_THRESHOLD_PX;
  const androidResizedOpen =
    editableFocused && baselineHeight - visualHeight > RESIZES_CONTENT_THRESHOLD_PX;
  return {
    insetPx: iosOverlayOpen ? rawInset : 0,
    open: iosOverlayOpen || androidResizedOpen,
  };
}

/**
 * Хук отслеживания экранной клавиатуры на мобильных устройствах (#1283).
 * Выставляет на `<html>`:
 * - CSS-переменную `--keyboard-inset` (px, ненулевая на iOS Safari);
 * - CSS-переменную `--visual-viewport-height` (px, фактическая видимая высота);
 * - атрибут `data-keyboard-open="true"` при открытой клавиатуре (прячет
 *   нижнюю панель навигации и убирает лишний `safe-area-inset-bottom`).
 */
export function useVisualViewportKeyboard(enabled: boolean): void {
  useEffect(() => {
    const root = document.documentElement;
    if (!enabled || typeof window === 'undefined' || !window.visualViewport) {
      root.style.removeProperty('--keyboard-inset');
      root.style.removeProperty('--visual-viewport-height');
      delete root.dataset.keyboardOpen;
      return;
    }

    const vv = window.visualViewport;
    let baselineHeight = Math.max(root.clientHeight, vv.height);
    let lastWidth = window.innerWidth;
    let frameId = 0;

    const apply = () => {
      frameId = 0;
      // При смене ориентации (ширины экрана) сбрасываем эталонную высоту.
      if (Math.abs(window.innerWidth - lastWidth) > 40) {
        lastWidth = window.innerWidth;
        baselineHeight = Math.max(root.clientHeight, vv.height);
      } else if (vv.height > baselineHeight) {
        baselineHeight = vv.height;
      }

      const { insetPx, open } = computeKeyboardState({
        layoutHeight: root.clientHeight,
        visualHeight: vv.height,
        visualOffsetTop: vv.offsetTop,
        visualScale: vv.scale || 1,
        baselineHeight,
        editableFocused: isEditableElement(document.activeElement),
      });

      root.style.setProperty('--keyboard-inset', `${insetPx}px`);
      root.style.setProperty('--visual-viewport-height', `${Math.round(vv.height)}px`);
      if (open) {
        root.dataset.keyboardOpen = 'true';
      } else {
        delete root.dataset.keyboardOpen;
      }
    };

    const schedule = () => {
      if (frameId !== 0) cancelAnimationFrame(frameId);
      frameId = requestAnimationFrame(apply);
    };

    apply();
    vv.addEventListener('resize', schedule);
    vv.addEventListener('scroll', schedule);
    window.addEventListener('focusin', schedule);
    window.addEventListener('focusout', schedule);

    return () => {
      if (frameId !== 0) cancelAnimationFrame(frameId);
      vv.removeEventListener('resize', schedule);
      vv.removeEventListener('scroll', schedule);
      window.removeEventListener('focusin', schedule);
      window.removeEventListener('focusout', schedule);
      root.style.removeProperty('--keyboard-inset');
      root.style.removeProperty('--visual-viewport-height');
      delete root.dataset.keyboardOpen;
    };
  }, [enabled]);
}
