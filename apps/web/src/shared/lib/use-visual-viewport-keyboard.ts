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

/** Минимальное описание Chromium VirtualKeyboard API (Chrome / Samsung Internet / Yandex Browser). */
interface VirtualKeyboardApi extends EventTarget {
  overlaysContent: boolean;
  readonly boundingRect: DOMRectReadOnly;
}

/** Возвращает VirtualKeyboard API, если браузер его поддерживает (Chromium Android в HTTPS). */
function getVirtualKeyboard(): VirtualKeyboardApi | null {
  if (typeof navigator === 'undefined') return null;
  const vk = (navigator as Navigator & { virtualKeyboard?: VirtualKeyboardApi }).virtualKeyboard;
  return vk && typeof vk.addEventListener === 'function' ? vk : null;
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
 * Вычисляет геометрию экранной клавиатуры кросс-платформенно (#1283):
 * - Chromium Android (`overlaysContent = true`): браузер не сжимает viewport и не панит
 *   экран при фокусе (0 рывков нижних шторок даже при появлении панели автозаполнения),
 *   а высота клавиатуры приходит из `virtualKeyboardHeight` (`navigator.virtualKeyboard.boundingRect.height`);
 * - iOS Safari / Firefox Android (`resizes-visual`): `insetPx = layoutHeight - vv.height - vv.offsetTop`;
 * - WebView со сжатием layout viewport: резервный детект по `baselineHeight - visualHeight`.
 */
export function computeKeyboardState(params: {
  layoutHeight: number;
  visualHeight: number;
  visualOffsetTop: number;
  visualScale: number;
  baselineHeight: number;
  editableFocused: boolean;
  /** Высота клавиатуры из `navigator.virtualKeyboard.boundingRect.height` (Chromium Android). */
  virtualKeyboardHeight?: number;
}): { insetPx: number; open: boolean } {
  const {
    layoutHeight,
    visualHeight,
    visualOffsetTop,
    visualScale,
    baselineHeight,
    editableFocused,
    virtualKeyboardHeight = 0,
  } = params;
  // При pinch-zoom уменьшение visualViewport не означает появление клавиатуры.
  if (visualScale > PINCH_ZOOM_THRESHOLD) {
    return { insetPx: 0, open: false };
  }
  const vkInset = Math.max(0, Math.round(virtualKeyboardHeight));
  const rawInset = Math.max(0, Math.round(layoutHeight - visualHeight - visualOffsetTop));
  const bestInset = Math.max(vkInset, rawInset);
  const overlayOpen = bestInset > KEYBOARD_INSET_THRESHOLD_PX;
  const resizedOpen =
    editableFocused && baselineHeight - visualHeight > RESIZES_CONTENT_THRESHOLD_PX;
  return {
    insetPx: overlayOpen ? bestInset : 0,
    open: overlayOpen || resizedOpen,
  };
}

/**
 * Хук отслеживания экранной клавиатуры, фиксации нижних шторок и автоскролла на мобильных (#1283):
 * - на Android Chromium включает `navigator.virtualKeyboard.overlaysContent = true`, полностью
 *   отключая браузерный авто-пан и дёрганье нижних шторок (в т.ч. при панели Яндекс.Клавиатуры);
 * - выставляет `--keyboard-inset`, `--visual-viewport-height`, `data-keyboard-open`, `data-mobile-shell`;
 * - удерживает нижние шторки-формы неподвижными, давая их скролл-телу запас снизу под клавиатуру
 *   и плавно прокручивая активное поле в видимую область.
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
    const vk = getVirtualKeyboard();
    const prevOverlaysContent = vk?.overlaysContent;
    if (vk) {
      try {
        // Запрещаем Chromium панить и ресайзить экран при появлении клавиатуры и полосы автозаполнения.
        vk.overlaysContent = true;
      } catch {
        /* игнорируем среды с read-only virtualKeyboard */
      }
    }

    const sheetController = createSheetKeyboardController();
    let baselineHeight = Math.max(root.clientHeight, vv.height);
    let lastWidth = window.innerWidth;
    let lastVisibleBottom = vv.offsetTop + vv.height;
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

      const layoutHeight = root.clientHeight;
      const vkHeight = vk?.boundingRect?.height ?? 0;
      const { insetPx, open } = computeKeyboardState({
        layoutHeight,
        visualHeight: vv.height,
        visualOffsetTop: vv.offsetTop,
        visualScale: vv.scale || 1,
        baselineHeight,
        editableFocused: isEditableElement(document.activeElement),
        virtualKeyboardHeight: vkHeight,
      });

      // Реальная нижняя видимая кромка над клавиатурой (учитывает и VirtualKeyboard API, и visualViewport).
      const visibleHeight =
        vkHeight > KEYBOARD_INSET_THRESHOLD_PX
          ? Math.max(0, Math.min(vv.height, layoutHeight - insetPx))
          : vv.height;
      const visualBottom = vv.offsetTop + visibleHeight;
      const shrank = visualBottom < lastVisibleBottom - 40;
      lastVisibleBottom = visualBottom;

      root.style.setProperty('--keyboard-inset', `${insetPx}px`);
      root.style.setProperty('--visual-viewport-height', `${Math.round(visibleHeight)}px`);
      if (open) {
        root.dataset.keyboardOpen = 'true';
        if (window.scrollY !== 0) window.scrollTo(0, 0);
      } else {
        delete root.dataset.keyboardOpen;
      }

      sheetController.sync({
        insetPx,
        layoutHeight,
        visualBottom,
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
        // Два прохода: при переключении полей с открытой клавиатурой и после полного выезда клавиатуры.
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
    vk?.addEventListener('geometrychange', schedule);
    window.addEventListener('focusin', onFocusIn);
    window.addEventListener('focusout', onFocusOut);

    return () => {
      if (frameId !== 0) cancelAnimationFrame(frameId);
      clearScrollTimers();
      sheetController.release();
      vv.removeEventListener('resize', schedule);
      vv.removeEventListener('scroll', schedule);
      vk?.removeEventListener('geometrychange', schedule);
      if (vk && typeof prevOverlaysContent === 'boolean') {
        try {
          vk.overlaysContent = prevOverlaysContent;
        } catch {
          /* игнорируем */
        }
      }
      window.removeEventListener('focusin', onFocusIn);
      window.removeEventListener('focusout', onFocusOut);
      root.style.removeProperty('--keyboard-inset');
      root.style.removeProperty('--visual-viewport-height');
      delete root.dataset.keyboardOpen;
      delete root.dataset.mobileShell;
    };
  }, [enabled]);
}
