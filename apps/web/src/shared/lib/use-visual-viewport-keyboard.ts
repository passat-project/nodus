import { useEffect } from 'react';

import {
  createSheetKeyboardController,
  scrollFocusedFieldIntoView,
} from './mobile-field-autoscroll.js';

/** Порог разницы layout vs visual viewport, отличающий клавиатуру от адресной строки браузера. */
const KEYBOARD_INSET_THRESHOLD_PX = 80;

/** Резервный порог сжатия visualViewport для редких WebView, принудительно ресайзящих layout viewport. */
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
 * Вычисляет геометрию экранной клавиатуры кросс-платформенно в режиме `interactive-widget=resizes-visual`
 * (одинаково на Android Chrome/Firefox/Samsung и iOS Safari):
 * - layout viewport остаётся стабильным (0 скачков/overshoot у нижних шторок);
 * - `insetPx = layoutHeight - vv.height - vv.offsetTop` точно равен видимой высоте клавиатуры;
 * - если сторонний WebView всё-таки сжимает layout viewport, `resizedOpen` всё равно определяет клавиатуру.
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
  const overlayOpen = rawInset > KEYBOARD_INSET_THRESHOLD_PX;
  const resizedOpen =
    editableFocused && baselineHeight - visualHeight > RESIZES_CONTENT_THRESHOLD_PX;
  return {
    insetPx: overlayOpen ? rawInset : 0,
    open: overlayOpen || resizedOpen,
  };
}

/**
 * Хук отслеживания экранной клавиатуры, фиксации нижних шторок и автоскролла на мобильных (#1283):
 * - в режиме `resizes-visual` выставляет `--keyboard-inset`, `--visual-viewport-height` и `data-keyboard-open`;
 * - помечает `data-mobile-shell="true"` для блокировки скролла корня внутри AppShell (без пана страницы);
 * - удерживает нижние шторки-формы неподвижными (без прыжка вверх и сужения обратно),
 *   добавляя внутреннему скроллеру место под клавиатуру и плавно поднимая активное поле в видимую зону.
 */
export function useVisualViewportKeyboard(enabled: boolean): void {
  useEffect(() => {
    const root = document.documentElement;
    if (!enabled || typeof window === 'undefined' || !window.visualViewport) {
      root.style.removeProperty('--keyboard-inset');
      root.style.removeProperty('--visual-viewport-height');
      delete root.dataset.keyboardOpen;
      delete root.dataset.mobileShell;
      return;
    }

    root.dataset.mobileShell = 'true';
    const vv = window.visualViewport;
    const sheetController = createSheetKeyboardController();
    let baselineHeight = Math.max(root.clientHeight, vv.height);
    let lastWidth = window.innerWidth;
    let lastVisualHeight = vv.height;
    let frameId = 0;
    const scrollTimers = new Set<number>();

    const clearScrollTimers = () => {
      for (const id of scrollTimers) window.clearTimeout(id);
      scrollTimers.clear();
    };

    const syncCurrentState = () => {
      // При смене ориентации (ширины экрана) сбрасываем эталонную высоту.
      if (Math.abs(window.innerWidth - lastWidth) > 40) {
        lastWidth = window.innerWidth;
        baselineHeight = Math.max(root.clientHeight, vv.height);
      } else if (vv.height > baselineHeight) {
        baselineHeight = vv.height;
      }

      const shrank = vv.height < lastVisualHeight - 40;
      lastVisualHeight = vv.height;

      const layoutHeight = root.clientHeight;
      const { insetPx, open } = computeKeyboardState({
        layoutHeight,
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
        // Защита от пана документа при фокусе в `resizes-visual`.
        if (window.scrollY !== 0) window.scrollTo(0, 0);
      } else {
        delete root.dataset.keyboardOpen;
      }

      sheetController.sync({
        insetPx,
        layoutHeight,
        visualBottom: vv.offsetTop + vv.height,
        activeElement: document.activeElement,
      });

      return { shrank, open };
    };

    const scheduleFieldScroll = (delays: readonly number[]) => {
      clearScrollTimers();
      for (const ms of delays) {
        const id = window.setTimeout(() => {
          scrollTimers.delete(id);
          const active = document.activeElement;
          if (!isEditableElement(active)) return;
          syncCurrentState();
          scrollFocusedFieldIntoView(active as HTMLElement);
        }, ms);
        scrollTimers.add(id);
      }
    };

    const apply = () => {
      frameId = 0;
      const { shrank } = syncCurrentState();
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
        // Два прохода: быстрый (переключение полей при уже открытой клавиатуре) и после выезда клавиатуры.
        scheduleFieldScroll([120, 320]);
      }
    };

    const onFocusOut = () => {
      clearScrollTimers();
      schedule();
    };

    apply();
    vv.addEventListener('resize', schedule);
    vv.addEventListener('scroll', schedule);
    window.addEventListener('focusin', onFocusIn);
    window.addEventListener('focusout', onFocusOut);

    return () => {
      if (frameId !== 0) cancelAnimationFrame(frameId);
      clearScrollTimers();
      sheetController.release();
      vv.removeEventListener('resize', schedule);
      vv.removeEventListener('scroll', schedule);
      window.removeEventListener('focusin', onFocusIn);
      window.removeEventListener('focusout', onFocusOut);
      root.style.removeProperty('--keyboard-inset');
      root.style.removeProperty('--visual-viewport-height');
      delete root.dataset.keyboardOpen;
      delete root.dataset.mobileShell;
    };
  }, [enabled]);
}
