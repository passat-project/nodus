import { useEffect } from 'react';

import { createSheetKeyboardController } from './mobile-field-autoscroll.js';

/** Порог разницы layout vs visual viewport, отличающий клавиатуру от адресной строки браузера. */
const KEYBOARD_INSET_THRESHOLD_PX = 80;

/** Резервный порог сжатия visualViewport для WebView, принудительно ресайзящих layout viewport. */
const RESIZES_CONTENT_THRESHOLD_PX = 120;

/** Порог pinch-zoom, при котором маленький visualViewport — это зум, а не клавиатура. */
const PINCH_ZOOM_THRESHOLD = 1.01;

/** Оверлейные слои (окна, шторки, поповеры): клавиатура в них не должна менять раскладку оболочки под ними. */
const OVERLAY_SELECTOR =
  '[data-slot="dialog-content"],[data-slot="sheet-content"],[data-slot="popover-content"],[data-radix-popper-content-wrapper]';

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
 * - Chromium Android (`overlaysContent = true`): высота из `navigator.virtualKeyboard.boundingRect`;
 * - iOS Safari / Firefox Android (`resizes-visual`): `layoutHeight - vv.height - vv.offsetTop`;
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
 * Хук отслеживания экранной клавиатуры на мобильных (#1283):
 * - на Android Chromium включает `navigator.virtualKeyboard.overlaysContent = true` (браузер не панит экран);
 * - выставляет `--keyboard-inset` и `--visual-viewport-height` для полноэкранных окон (поиск, уведомления);
 * - `--shell-keyboard-inset` и `data-keyboard-open` — ТОЛЬКО когда поле в самой оболочке (композер чата,
 *   карточка): клавиатура в шторке не сжимает и не двигает приложение под ней;
 * - нижние шторки фиксирует `createSheetKeyboardController`: по тапу шторка прибивается к экрану
 *   по верхней кромке и больше не прыгает от панели браузера и промежуточных замеров клавиатуры.
 */
export function useVisualViewportKeyboard(enabled: boolean): void {
  useEffect(() => {
    const root = document.documentElement;
    const clearVars = () => {
      root.style.removeProperty('--keyboard-inset');
      root.style.removeProperty('--shell-keyboard-inset');
      root.style.removeProperty('--visual-viewport-height');
      delete root.dataset.keyboardOpen;
      delete root.dataset.mobileShell;
    };
    if (!enabled || typeof window === 'undefined' || !window.visualViewport) {
      clearVars();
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

    const sheets = createSheetKeyboardController();
    let baselineHeight = Math.max(root.clientHeight, vv.height);
    let lastWidth = window.innerWidth;
    let frameId = 0;

    /** Замер клавиатуры: inset для CSS и верхняя кромка на экране (`null` — клавиатуры нет). */
    const measure = () => {
      if (Math.abs(window.innerWidth - lastWidth) > 40) {
        lastWidth = window.innerWidth;
        baselineHeight = Math.max(root.clientHeight, vv.height);
      } else if (vv.height > baselineHeight) {
        baselineHeight = vv.height;
      }
      const layoutHeight = root.clientHeight;
      const vkHeight = vk?.boundingRect?.height ?? 0;
      const state = computeKeyboardState({
        layoutHeight,
        visualHeight: vv.height,
        visualOffsetTop: vv.offsetTop,
        visualScale: vv.scale || 1,
        baselineHeight,
        editableFocused: isEditableElement(document.activeElement),
        virtualKeyboardHeight: vkHeight,
      });
      let kbTop: number | null = null;
      if (state.open) {
        kbTop =
          vkHeight > KEYBOARD_INSET_THRESHOLD_PX
            ? layoutHeight - vkHeight
            : Math.max(0, Math.min(vv.height, layoutHeight - state.insetPx));
      }
      return { ...state, kbTop, layoutHeight };
    };

    const apply = () => {
      frameId = 0;
      const { insetPx, open, kbTop, layoutHeight } = measure();
      const active = document.activeElement;
      const inShell = open && !(active instanceof Element && active.closest(OVERLAY_SELECTOR));

      root.style.setProperty('--keyboard-inset', `${insetPx}px`);
      root.style.setProperty('--shell-keyboard-inset', `${inShell ? insetPx : 0}px`);
      root.style.setProperty(
        '--visual-viewport-height',
        `${Math.round(kbTop ?? Math.min(vv.height, layoutHeight))}px`,
      );
      if (inShell) root.dataset.keyboardOpen = 'true';
      else delete root.dataset.keyboardOpen;
      if (open && window.scrollY !== 0) window.scrollTo(0, 0);

      // Страховка: клавиатура открылась в шторке мимо тапа/фокуса (программно, после
      // вставки) — всё равно берём шторку под контроль, не отдавая её браузеру.
      if (
        open &&
        !sheets.isLocked() &&
        active instanceof HTMLElement &&
        isEditableElement(active)
      ) {
        sheets.focusIn(active, true, kbTop);
      }

      sheets.sync(kbTop);
    };

    const schedule = () => {
      if (frameId !== 0) cancelAnimationFrame(frameId);
      frameId = requestAnimationFrame(apply);
    };

    const onFocusIn = (e: FocusEvent) => {
      const target = e.target;
      if (target instanceof HTMLElement && isEditableElement(target)) {
        // Синхронно, ДО выезда клавиатуры: шторка фиксируется и начинает подъём вместе с ней.
        const { open, kbTop } = measure();
        sheets.focusIn(target, open, kbTop);
      }
      schedule();
    };

    /**
     * Тап по УЖЕ активному полю: клавиатуру свернули «Назад», фокус остался в поле, и повторный
     * тап снова открывает клавиатуру БЕЗ события focusin. Раньше в этот момент шторку двигал сам
     * браузер со скачками (второй тап дёргался, первый нет, #1283). Именно click, а не
     * pointerdown: начало прокрутки формы пальцем по полю не должно поднимать шторку.
     */
    const onClick = (e: MouseEvent) => {
      const target = e.target;
      if (!(target instanceof Element)) return;
      const active = document.activeElement;
      if (!(active instanceof HTMLElement) || !isEditableElement(active)) return;
      if (target !== active && !active.contains(target)) return;
      const { open, kbTop } = measure();
      if (open && sheets.isLocked()) return; // клавиатура стоит — это перестановка курсора
      sheets.focusIn(active, open, kbTop);
      schedule();
    };

    apply();
    vv.addEventListener('resize', schedule);
    vv.addEventListener('scroll', schedule);
    vk?.addEventListener('geometrychange', schedule);
    window.addEventListener('focusin', onFocusIn);
    window.addEventListener('focusout', schedule);
    window.addEventListener('click', onClick, true);

    return () => {
      if (frameId !== 0) cancelAnimationFrame(frameId);
      sheets.release();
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
      window.removeEventListener('focusout', schedule);
      window.removeEventListener('click', onClick, true);
      clearVars();
    };
  }, [enabled]);
}
