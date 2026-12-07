/** Комфортный запас (px) сверху и снизу вокруг сфокусированного поля ввода. */
const TOP_MARGIN_PX = 20;
const BOTTOM_MARGIN_PX = 24;

/** Порог верхней кромки: поднимаем только крошечные 1–2-польные диалоги (< 45% высоты экрана),
 *  которые иначе целиком ушли бы под клавиатуру; все полноценные формы стоят на месте (`0px` сдвига). */
const COMPACT_SHEET_TOP_RATIO = 0.55;

/** Плавный доезд короткого диалога — гасит двухэтапный скачок при появлении полосы автозаполнения клавиатуры. */
const COMPACT_LIFT_TRANSITION = 'translate 160ms cubic-bezier(0.23, 1, 0.32, 1)';

/** Минимальный безопасный зазор сверху при подъёме короткой шторки. */
const COMPACT_SHEET_TOP_GAP_PX = 16;

/** Селектор всех нижних мобильных слайдеров/шторок, которые не должны прыгать при клавиатуре (#1283). */
export const BOTTOM_SHEET_SELECTOR =
  '[data-mobile-form],[data-mobile-form-actions],[data-slot="sheet-content"][data-side="bottom"],[data-mobile-sheet="true"]';

interface ActiveSheetLock {
  sheet: HTMLElement;
  scroller: HTMLElement | null;
  baseHeight: number;
  baseTop: number;
  basePaddingBottom: number;
  prevSheetHeight: string;
  prevSheetTranslate: string;
  prevSheetTransition: string;
  prevScrollerPaddingBottom: string;
  liftCompact: boolean;
}

/** Находит внутренний скроллируемый контейнер нижнего слайдера. */
function findSheetScroller(sheet: HTMLElement, activeElement: Element | null): HTMLElement | null {
  const marked = sheet.querySelector<HTMLElement>('[data-mobile-form-body]');
  if (marked) return marked;
  if (activeElement instanceof HTMLElement) {
    for (let el = activeElement.parentElement; el && el !== sheet; el = el.parentElement) {
      const style = window.getComputedStyle(el);
      if (style.overflowY === 'auto' || style.overflowY === 'scroll') return el;
    }
  }
  const sheetStyle = window.getComputedStyle(sheet);
  if (sheetStyle.overflowY === 'auto' || sheetStyle.overflowY === 'scroll') return sheet;
  return null;
}

/** Находит ближайший внутренний вертикальный скролл-контейнер поля (не `html`/`body`). */
export function findScrollParent(field: HTMLElement): HTMLElement | null {
  for (let el = field.parentElement; el; el = el.parentElement) {
    if (el === document.body || el === document.documentElement) break;
    const style = window.getComputedStyle(el);
    const scrollableY = style.overflowY === 'auto' || style.overflowY === 'scroll';
    if (
      scrollableY &&
      (el.scrollHeight > el.clientHeight + 2 || el.hasAttribute('data-mobile-form-body'))
    ) {
      return el;
    }
  }
  return null;
}

/** Вычисляет верхнюю границу липкого футера (если он перекрывает низ контейнера). */
function stickyFooterTop(container: HTMLElement): number | null {
  const host = container.closest<HTMLElement>(
    '[data-mobile-form],[data-mobile-form-actions],[data-slot="sheet-content"],[data-card-surface]',
  );
  if (!host) return null;
  const footer = host.querySelector<HTMLElement>('[data-slot="dialog-footer"],[data-sheet-footer]');
  if (!footer || footer === container || !container.contains(footer)) return null;
  const rect = footer.getBoundingClientRect();
  return rect.height > 0 ? rect.top : null;
}

/**
 * Контроллер стабильной геометрии нижних шторок при появлении/скрытии клавиатуры (#1283):
 * - для полноценных форм («Создать задачу/контрагента/проект», «Фильтры») замораживает
 *   внешнюю высоту шторки (`0px` движения, никаких прыжков вверх и сужения обратно) и
 *   добавляет внутреннему скроллеру запас снизу, чтобы докручивать даже нижние поля;
 * - для коротких 1–2-польных диалогов (которые иначе целиком скрылись бы за клавиатурой)
 *   поднимает шторку одним GPU-свойством `translate` ровно на высоту клавиатуры.
 */
export function createSheetKeyboardController() {
  let active: ActiveSheetLock | null = null;

  const release = () => {
    if (!active) return;
    const {
      sheet,
      scroller,
      prevSheetHeight,
      prevSheetTranslate,
      prevSheetTransition,
      prevScrollerPaddingBottom,
    } = active;
    if (sheet.isConnected) {
      sheet.style.height = prevSheetHeight;
      sheet.style.translate = prevSheetTranslate;
      sheet.style.transition = prevSheetTransition;
    }
    if (scroller?.isConnected) {
      scroller.style.paddingBottom = prevScrollerPaddingBottom;
    }
    active = null;
  };

  const sync = (params: {
    insetPx: number;
    layoutHeight: number;
    visualBottom: number;
    activeElement: Element | null;
  }) => {
    const { insetPx, layoutHeight, visualBottom, activeElement } = params;
    if (insetPx <= 0) {
      release();
      return;
    }

    const targetSheet =
      activeElement?.closest<HTMLElement>(BOTTOM_SHEET_SELECTOR) ??
      (active?.sheet.isConnected ? active.sheet : null);
    if (!targetSheet) {
      release();
      return;
    }

    if (!active || active.sheet !== targetSheet) {
      release();
      const rect = targetSheet.getBoundingClientRect();
      if (rect.height <= 0) return;
      const scroller = findSheetScroller(targetSheet, activeElement);
      const basePaddingBottom = scroller
        ? Number.parseFloat(window.getComputedStyle(scroller).paddingBottom) || 0
        : 0;
      active = {
        sheet: targetSheet,
        scroller,
        baseHeight: rect.height,
        baseTop: rect.top,
        basePaddingBottom,
        prevSheetHeight: targetSheet.style.height,
        prevSheetTranslate: targetSheet.style.translate,
        prevSheetTransition: targetSheet.style.transition,
        prevScrollerPaddingBottom: scroller ? scroller.style.paddingBottom : '',
        liftCompact: layoutHeight > 0 && rect.top > layoutHeight * COMPACT_SHEET_TOP_RATIO,
      };
    }

    if (active.liftCompact) {
      const lift = Math.min(
        insetPx,
        Math.max(0, Math.round(active.baseTop - COMPACT_SHEET_TOP_GAP_PX)),
      );
      active.sheet.style.transition = COMPACT_LIFT_TRANSITION;
      active.sheet.style.translate = lift > 0 ? `0 -${lift}px` : active.prevSheetTranslate;
      return;
    }

    // Высокая шторка формы: внешняя рамка остаётся неподвижной, скролл-тело получает место под клавиатуру.
    active.sheet.style.height = `${Math.round(active.baseHeight)}px`;
    active.sheet.style.translate = active.prevSheetTranslate;

    if (active.scroller?.isConnected) {
      const scrollerRect = active.scroller.getBoundingClientRect();
      const overlap = Math.max(0, Math.round(scrollerRect.bottom - visualBottom));
      if (overlap > 0) {
        active.scroller.style.paddingBottom = `${Math.round(
          active.basePaddingBottom + overlap + BOTTOM_MARGIN_PX,
        )}px`;
      } else {
        active.scroller.style.paddingBottom = active.prevScrollerPaddingBottom;
      }
    }
  };

  return { sync, release };
}

/**
 * Плавно прокручивает ближайший внутренний контейнер формы/карточки так, чтобы
 * активное поле ввода (вместе с его `<label>`) не перекрывалось экранной клавиатурой
 * и липким футером действий (#1283).
 * Композер чата (`[data-mobile-keyboard-safe]`) приклеен к низу сам — не трогаем.
 */
export function scrollFocusedFieldIntoView(field: HTMLElement): boolean {
  if (!field.isConnected || field.closest('[data-mobile-keyboard-safe]')) return false;

  const target = field.closest<HTMLElement>('label') ?? field;
  const targetRect = target.getBoundingClientRect();
  if (targetRect.height <= 0) return false;

  const vv = window.visualViewport;
  const vkHeight =
    typeof navigator !== 'undefined'
      ? ((
          navigator as Navigator & {
            virtualKeyboard?: { boundingRect?: { height?: number } };
          }
        ).virtualKeyboard?.boundingRect?.height ?? 0)
      : 0;
  const viewportTop = vv ? vv.offsetTop : 0;
  const rawBottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
  const viewportBottom =
    vkHeight > 80
      ? Math.min(rawBottom, document.documentElement.clientHeight - vkHeight)
      : rawBottom;
  const container = findScrollParent(field);

  if (!container) {
    // Внутри фиксированной шторки никогда не вызываем window-level scrollIntoView —
    // иначе браузер панит весь visualViewport, вызывая визуальный скачок.
    if (field.closest(BOTTOM_SHEET_SELECTOR)) return false;
    if (targetRect.bottom > viewportBottom - BOTTOM_MARGIN_PX || targetRect.top < viewportTop) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
      return true;
    }
    return false;
  }

  const containerRect = container.getBoundingClientRect();
  const visibleTop = Math.max(containerRect.top, viewportTop) + TOP_MARGIN_PX;
  const footerTop = stickyFooterTop(container);
  const hardBottom = Math.min(
    containerRect.bottom,
    viewportBottom,
    footerTop !== null ? footerTop : Number.POSITIVE_INFINITY,
  );
  const visibleBottom = hardBottom - BOTTOM_MARGIN_PX;

  // Поле вместе с подписью уже целиком в видимой зоне — не дёргаем скролл.
  if (targetRect.top >= visibleTop && targetRect.bottom <= visibleBottom) {
    return false;
  }

  let delta = 0;
  if (targetRect.bottom > visibleBottom) {
    // Поднимаем поле над клавиатурой/футером, не уводя его верх выше visibleTop.
    const maxPushUp = Math.max(0, targetRect.top - visibleTop);
    delta = Math.min(targetRect.bottom - visibleBottom, maxPushUp);
  } else if (targetRect.top < visibleTop) {
    delta = targetRect.top - visibleTop;
  }

  if (Math.abs(delta) < 4) return false;
  const nextTop = Math.max(0, container.scrollTop + delta);
  if (typeof container.scrollTo === 'function') {
    container.scrollTo({ top: nextTop, behavior: 'smooth' });
  } else {
    container.scrollTop = nextTop;
  }
  return true;
}
