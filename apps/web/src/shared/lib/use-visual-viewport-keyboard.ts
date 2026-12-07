import { useEffect } from 'react';

import { scrollFocusedFieldIntoView } from './mobile-field-autoscroll.js';

/** Порог разницы layout vs visual viewport, отличающий клавиатуру от панелей браузера (iOS Safari). */
const KEYBOARD_INSET_THRESHOLD_PX = 80;

/** Порог сжатия visualViewport для Android с `interactive-widget=resizes-content`. */
const RESIZES_CONTENT_THRESHOLD_PX = 120;

/** Порог pinch-zoom, при котором маленький visualViewport — это зум, а не клавиатура. */
const PINCH_ZOOM_THRESHOLD = 1.01;

/**
 * Определяет iOS / iPadOS WebKit, который не поддерживает `interactive-widget=resizes-content`
 * и накладывает клавиатуру поверх layout viewport (только там нужен `--keyboard-inset`).
 * На Android Chrome `resizes-content` сам сжимает `100dvh` и `bottom: 0`; выставление
 * `--keyboard-inset` на промежуточных кадрах анимации клавиатуры даёт скачок вверх-вниз.
 */
export function isOverlayKeyboardPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  if (/iPad|iPhone|iPod/.test(ua)) return true;
  return navigator.platform === 'MacIntel' && (navigator.maxTouchPoints ?? 0) > 1;
}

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
 * - iOS Safari (`overlayKeyboard = true`): клавиатура перекрывает layout viewport →
 *   `inset = clientHeight - vv.height - vv.offsetTop > 80`.
 * - Android Chrome/Firefox с `resizes-content` (`overlayKeyboard = false`): layout viewport
 *   сжимается сам, поэтому `insetPx` строго `0` (исключает double-offset дёрганье шторки),
 *   а открытие клавиатуры определяется по падению `vv.height` относительно базовой высоты.
 */
export function computeKeyboardState(params: {
  layoutHeight: number;
  visualHeight: number;
  visualOffsetTop: number;
  visualScale: number;
  baselineHeight: number;
  editableFocused: boolean;
  /** True только на iOS Safari (overlay-клавиатура). По умолчанию авто-эвристика для тестов. */
  overlayKeyboard?: boolean;
}): { insetPx: number; open: boolean } {
  const {
    layoutHeight,
    visualHeight,
    visualOffsetTop,
    visualScale,
    baselineHeight,
    editableFocused,
    overlayKeyboard = true,
  } = params;
  // При pinch-zoom уменьшение visualViewport не означает появление клавиатуры.
  if (visualScale > PINCH_ZOOM_THRESHOLD) {
    return { insetPx: 0, open: false };
  }
  const rawInset = Math.max(0, Math.round(layoutHeight - visualHeight - visualOffsetTop));
  const iosOverlayOpen = overlayKeyboard && rawInset > KEYBOARD_INSET_THRESHOLD_PX;
  const androidResizedOpen =
    (editableFocused || rawInset > KEYBOARD_INSET_THRESHOLD_PX) &&
    baselineHeight - visualHeight > RESIZES_CONTENT_THRESHOLD_PX;
  return {
    insetPx: iosOverlayOpen ? rawInset : 0,
    open: iosOverlayOpen || androidResizedOpen,
  };
}

/**
 * Хук отслеживания экранной клавиатуры и автоскролла к активному полю на мобильных (#1283):
 * - на iOS Safari выставляет `--keyboard-inset` и `--visual-viewport-height`;
 * - на Android с `resizes-content` оставляет нативный 60fps `100dvh` и `--keyboard-inset: 0px`,
 *   устраняя дёрганье нижних шторок при появлении/скрытии клавиатуры;
 * - выставляет `data-keyboard-open="true"` при открытой клавиатуре (прячет нижнюю навигацию);
 * - при фокусе в поле и после сжатия viewport плавно прокручивает форму к активному полю.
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
    const overlayKeyboard = isOverlayKeyboardPlatform();
    let baselineHeight = Math.max(root.clientHeight, vv.height);
    let lastWidth = window.innerWidth;
    let lastVisualHeight = vv.height;
    let frameId = 0;
    const scrollTimers = new Set<number>();

    const clearScrollTimers = () => {
      for (const id of scrollTimers) window.clearTimeout(id);
      scrollTimers.clear();
    };

    const scheduleFieldScroll = (delays: readonly number[]) => {
      clearScrollTimers();
      for (const ms of delays) {
        const id = window.setTimeout(() => {
          scrollTimers.delete(id);
          const active = document.activeElement;
          if (isEditableElement(active)) {
            scrollFocusedFieldIntoView(active as HTMLElement);
          }
        }, ms);
        scrollTimers.add(id);
      }
    };

    const apply = () => {
      frameId = 0;
      // При смене ориентации (ширины экрана) сбрасываем эталонную высоту.
      if (Math.abs(window.innerWidth - lastWidth) > 40) {
        lastWidth = window.innerWidth;
        baselineHeight = Math.max(root.clientHeight, vv.height);
      } else if (vv.height > baselineHeight) {
        baselineHeight = vv.height;
      }

      const shrank = vv.height < lastVisualHeight - 40;
      lastVisualHeight = vv.height;

      const { insetPx, open } = computeKeyboardState({
        layoutHeight: root.clientHeight,
        visualHeight: vv.height,
        visualOffsetTop: vv.offsetTop,
        visualScale: vv.scale || 1,
        baselineHeight,
        editableFocused: isEditableElement(document.activeElement),
        overlayKeyboard,
      });

      root.style.setProperty('--keyboard-inset', `${insetPx}px`);
      if (overlayKeyboard) {
        root.style.setProperty('--visual-viewport-height', `${Math.round(vv.height)}px`);
      } else {
        root.style.removeProperty('--visual-viewport-height');
      }
      if (open) {
        root.dataset.keyboardOpen = 'true';
      } else {
        delete root.dataset.keyboardOpen;
      }

      if (shrank && isEditableElement(document.activeElement)) {
        scrollFocusedFieldIntoView(document.activeElement as HTMLElement);
      }
    };

    const schedule = () => {
      if (frameId !== 0) cancelAnimationFrame(frameId);
      frameId = requestAnimationFrame(apply);
    };

    const onFocusIn = (e: FocusEvent) => {
      schedule();
      if (isEditableElement(e.target as Element | null)) {
        // Два прохода: быстрый (если клавиатура уже открыта при смене поля) и после анимации клавиатуры.
        scheduleFieldScroll([100, 320]);
      }
    };

    const onFocusOut = () => {
      clearScrollTimers();
      schedule();
    };

    apply();
    vv.addEventListener('resize', schedule);
    if (overlayKeyboard) vv.addEventListener('scroll', schedule);
    window.addEventListener('focusin', onFocusIn);
    window.addEventListener('focusout', onFocusOut);

    return () => {
      if (frameId !== 0) cancelAnimationFrame(frameId);
      clearScrollTimers();
      vv.removeEventListener('resize', schedule);
      if (overlayKeyboard) vv.removeEventListener('scroll', schedule);
      window.removeEventListener('focusin', onFocusIn);
      window.removeEventListener('focusout', onFocusOut);
      root.style.removeProperty('--keyboard-inset');
      root.style.removeProperty('--visual-viewport-height');
      delete root.dataset.keyboardOpen;
    };
  }, [enabled]);
}
