import {
  BOTTOM_MARGIN_PX,
  BOTTOM_SHEET_SELECTOR,
  scrollFocusedFieldIntoView,
} from './mobile-field-scroll.js';

// Прокрутка поля к видимой зоне живёт в mobile-field-scroll.ts (I5); здесь — контроллер шторок.
export {
  BOTTOM_SHEET_SELECTOR,
  findScrollParent,
  scrollFocusedFieldIntoView,
} from './mobile-field-scroll.js';

/** Шторка ниже этой доли экрана (короткая форма из 1–2 полей) целиком поднимается над клавиатурой. */
const LIFTABLE_TOP_RATIO = 0.45;
/** Минимальный зазор сверху при подъёме короткой шторки. */
const LIFT_TOP_GAP_PX = 16;
/** Изменения клавиатуры меньше порога (полоса подсказок, дрожание замеров) шторку не двигают. */
const MIN_GEOMETRY_DELTA_PX = 10;
/** Сколько мс высота клавиатуры должна не меняться, прежде чем шторка к ней подстроится. */
const SETTLE_MS = 90;
/** Ждём возврата нижней панели браузера (Яндекс/Samsung) после скрытия клавиатуры. */
const RELEASE_FALLBACK_MS = 450;
/** Если клавиатура так и не появилась после тапа (физическая клавиатура), снимаем предсказание. */
const PREDICT_TIMEOUT_MS = 900;
/** Оценка верхней кромки клавиатуры до первого замера (доля высоты экрана). */
const DEFAULT_KEYBOARD_TOP_RATIO = 0.56;
/** Плавный доезд шторки по кривой, близкой к анимации клавиатуры Android/iOS. */
const LIFT_TRANSITION = 'translate 240ms cubic-bezier(0.2, 0.8, 0.2, 1)';

/** Свойства инлайн-стиля, которые контроллер временно перехватывает у шторки. */
const LOCKED_PROPS = ['top', 'bottom', 'height', 'translate', 'transition'] as const;

/** Ключ кэша верхней кромки клавиатуры: размер экрана + ориентация. */
function keyboardCacheKey(): string {
  const portrait = window.innerHeight >= window.innerWidth ? 'p' : 'l';
  return `nodus-kb-top:${window.screen?.width ?? 0}x${window.screen?.height ?? 0}:${portrait}`;
}

/** Читает запомненную верхнюю кромку клавиатуры (px от верха экрана) для мгновенного синхронного подъёма. */
function readCachedKeyboardTop(): number | null {
  try {
    const raw = window.localStorage.getItem(keyboardCacheKey());
    const value = raw === null ? Number.NaN : Number(raw);
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

/** Запоминает устоявшуюся верхнюю кромку клавиатуры. */
function writeCachedKeyboardTop(value: number): void {
  try {
    window.localStorage.setItem(keyboardCacheKey(), String(Math.round(value)));
  } catch {
    /* приватный режим без localStorage — работаем без кэша */
  }
}

/** Текущее вертикальное смещение элемента от свойства `translate` (учитывает идущий transition). */
function currentTranslateY(el: HTMLElement): number {
  const value = window.getComputedStyle(el).translate;
  if (!value || value === 'none') return 0;
  const parts = value.split(/\s+/);
  return parts.length > 1 ? Number.parseFloat(parts[1]!) || 0 : 0;
}

/** Находит внутренний скроллируемый контейнер нижнего слайдера. */
function findSheetScroller(sheet: HTMLElement, field: Element | null): HTMLElement | null {
  if (field instanceof HTMLElement) {
    for (let el = field.parentElement; el && el !== sheet; el = el.parentElement) {
      if (el.hasAttribute('data-mobile-form-body')) return el;
      const style = window.getComputedStyle(el);
      if (style.overflowY === 'auto' || style.overflowY === 'scroll') return el;
    }
  }
  return sheet.querySelector<HTMLElement>('[data-mobile-form-body]');
}

/** Состояние зафиксированной шторки на время сеанса клавиатуры. */
interface SheetLock {
  /** Позиционируемый элемент (обёртка Radix у поповеров-шторок, иначе сама шторка). */
  el: HTMLElement;
  scroller: HTMLElement | null;
  /** Верх шторки на экране в момент тапа — шторка остаётся ровно здесь, что бы ни делал браузер. */
  screenTop: number;
  height: number;
  liftable: boolean;
  /** Высота layout viewport в момент фиксации — по её возврату панель браузера вернулась. */
  baselineLayout: number;
  basePaddingBottom: number;
  prevScrollerPadding: string;
  prevStyle: Record<string, [string, string]>;
  /** Применённая верхняя кромка клавиатуры на экране (`null` — клавиатуры нет). */
  appliedKbTop: number | null;
  lift: number;
  phase: 'predicted' | 'open' | 'closing';
  pendingKbTop: number | null;
  settleTimer: number;
  releaseTimer: number;
  predictTimer: number;
}

/** Окружение контроллера: текущие высота layout viewport и пан visualViewport. */
export interface SheetKeyboardEnv {
  layoutHeight: () => number;
  pan: () => number;
}

/** Окружение браузера по умолчанию. */
const browserEnv: SheetKeyboardEnv = {
  layoutHeight: () => document.documentElement.clientHeight || window.innerHeight,
  pan: () => window.visualViewport?.offsetTop ?? 0,
};

/**
 * Контроллер неподвижных нижних шторок при клавиатуре (#1283).
 *
 * Корень дёрганья: браузеры с нижней панелью (Яндекс.Браузер, Samsung Internet) прячут её при
 * выезде клавиатуры и возвращают после — высота страницы меняется дважды, и всё, что прижато
 * к низу (`bottom: 0`), прыгает два раза; плюс Chromium на Android отдаёт промежуточные
 * «перелёты» высоты клавиатуры. Поэтому в момент тапа по полю шторка фиксируется
 * по ВЕРХНЕЙ кромке в пикселях экрана (`top`/`height` с `!important`): изменения низа
 * страницы её больше не двигают. Дальше:
 * - короткая шторка (1–2 поля) один раз плавно поднимается (`translate`) ровно над клавиатурой,
 *   сразу по тапу — по запомненной высоте клавиатуры, синхронно с её анимацией;
 * - высокая форма не двигается вовсе: тело получает запас снизу и прокручивает поле в видимую зону;
 * - новые замеры клавиатуры применяются, только когда устоялись (`SETTLE_MS`) и отличаются заметно.
 */
export function createSheetKeyboardController(env: SheetKeyboardEnv = browserEnv) {
  let lock: SheetLock | null = null;

  const clearTimers = (l: SheetLock) => {
    window.clearTimeout(l.settleTimer);
    window.clearTimeout(l.releaseTimer);
    window.clearTimeout(l.predictTimer);
  };

  /** Полностью возвращает шторке её стили (после закрытия клавиатуры и возврата панели браузера). */
  const release = () => {
    const l = lock;
    if (!l) return;
    lock = null;
    clearTimers(l);
    for (const prop of LOCKED_PROPS) {
      l.el.style.removeProperty(prop);
      const [value, priority] = l.prevStyle[prop] ?? ['', ''];
      if (value) l.el.style.setProperty(prop, value, priority);
    }
    if (l.scroller?.isConnected) l.scroller.style.paddingBottom = l.prevScrollerPadding;
  };

  /** Ставит шторку на экранную позицию с учётом пана visualViewport (мгновенно, без анимации). */
  const applyTop = (l: SheetLock) => {
    l.el.style.setProperty('top', `${Math.round(l.screenTop + env.pan())}px`, 'important');
  };

  /** Применяет геометрию под клавиатуру с верхней кромкой `kbTop` (экранные px) или без неё. */
  const applyGeometry = (l: SheetLock, kbTop: number | null) => {
    l.appliedKbTop = kbTop;
    applyTop(l);
    const bottom = l.screenTop + l.height;
    const need = kbTop === null ? 0 : Math.max(0, bottom - kbTop);
    const lift = l.liftable ? Math.min(need, Math.max(0, l.screenTop - LIFT_TOP_GAP_PX)) : 0;
    const overlap = Math.max(0, need - lift);
    const offsetY = -lift - currentTranslateY(l.el);
    l.lift = lift;
    l.el.style.setProperty('translate', lift > 0 ? `0 -${Math.round(lift)}px` : '0 0', 'important');

    if (l.scroller?.isConnected) {
      l.scroller.style.paddingBottom =
        overlap > 0
          ? `${Math.round(l.basePaddingBottom + overlap + BOTTOM_MARGIN_PX)}px`
          : l.prevScrollerPadding;
    }

    const active = document.activeElement;
    if (kbTop !== null && active instanceof HTMLElement && l.el.contains(active)) {
      scrollFocusedFieldIntoView(active, { visibleBottom: kbTop + env.pan(), offsetY });
    }
  };

  /** Фиксирует шторку по верхней кромке экрана в момент тапа (до выезда клавиатуры и панели браузера). */
  const freeze = (sheet: HTMLElement, field: Element): SheetLock | null => {
    const el = sheet.closest<HTMLElement>('[data-radix-popper-content-wrapper]') ?? sheet;
    // offsetTop/offsetHeight не учитывают transform (анимация выезда, свайп) — берём «чистую» геометрию.
    const height = el.offsetHeight;
    if (height <= 0) return null;
    const layoutHeight = env.layoutHeight();
    const screenTop = el.offsetTop - env.pan();
    const scroller = findSheetScroller(sheet, field);
    const prevStyle: Record<string, [string, string]> = {};
    for (const prop of LOCKED_PROPS) {
      prevStyle[prop] = [el.style.getPropertyValue(prop), el.style.getPropertyPriority(prop)];
    }
    const l: SheetLock = {
      el,
      scroller,
      screenTop,
      height,
      liftable: layoutHeight > 0 && screenTop > layoutHeight * LIFTABLE_TOP_RATIO,
      baselineLayout: layoutHeight,
      basePaddingBottom: scroller
        ? Number.parseFloat(window.getComputedStyle(scroller).paddingBottom) || 0
        : 0,
      prevScrollerPadding: scroller ? scroller.style.paddingBottom : '',
      prevStyle,
      appliedKbTop: null,
      lift: 0,
      phase: 'predicted',
      pendingKbTop: null,
      settleTimer: 0,
      releaseTimer: 0,
      predictTimer: 0,
    };
    el.style.setProperty('bottom', 'auto', 'important');
    el.style.setProperty('height', `${height}px`, 'important');
    el.style.setProperty('transition', LIFT_TRANSITION, 'important');
    applyTop(l);
    return l;
  };

  /** Тап по полю внутри шторки: фиксируем её и сразу поднимаем по запомненной высоте клавиатуры. */
  const focusIn = (field: HTMLElement, keyboardOpen: boolean, kbTopNow: number | null) => {
    const sheet = field.closest<HTMLElement>(BOTTOM_SHEET_SELECTOR);
    if (!sheet || field.closest('[data-mobile-keyboard-safe]')) return;
    const host = sheet.closest<HTMLElement>('[data-radix-popper-content-wrapper]') ?? sheet;

    if (lock && lock.el !== host) release();
    if (lock) {
      // Переход между полями той же шторки: клавиатура уже стоит — только докручиваем поле.
      window.clearTimeout(lock.releaseTimer);
      lock.releaseTimer = 0;
      if (lock.phase === 'closing') lock.phase = keyboardOpen ? 'open' : 'predicted';
      applyGeometry(lock, keyboardOpen ? kbTopNow : (lock.appliedKbTop ?? predictKbTop()));
      return;
    }

    const l = freeze(sheet, field);
    if (!l) return;
    lock = l;
    if (keyboardOpen && kbTopNow !== null) {
      l.phase = 'open';
      applyGeometry(l, kbTopNow);
      return;
    }
    // Предсказание: шторка начинает подъём одновременно с клавиатурой, а поле заранее оказывается
    // над её кромкой — браузеру не нужно панить экран, второго скачка нет.
    applyGeometry(l, predictKbTop());
    l.predictTimer = window.setTimeout(() => {
      if (lock === l && l.phase === 'predicted') {
        applyGeometry(l, null);
        release();
      }
    }, PREDICT_TIMEOUT_MS);
  };

  /** Ожидаемая верхняя кромка клавиатуры: из кэша или оценка по высоте экрана. */
  const predictKbTop = (): number =>
    readCachedKeyboardTop() ?? Math.round(env.layoutHeight() * DEFAULT_KEYBOARD_TOP_RATIO);

  /** Новый замер клавиатуры (`kbTop` — экранные px верхней кромки, `null` — клавиатура скрыта). */
  const sync = (kbTop: number | null) => {
    const l = lock;
    if (!l) return;
    if (!l.el.isConnected) {
      release();
      return;
    }
    applyTop(l);

    if (kbTop === null) {
      if (l.phase === 'predicted') return; // клавиатура ещё выезжает — ждём её или таймаут
      if (l.phase === 'open') {
        l.phase = 'closing';
        window.clearTimeout(l.settleTimer);
        applyGeometry(l, null);
      }
      // Отпускаем шторку, когда панель браузера вернулась (высота как до тапа) или по таймауту.
      if (Math.abs(env.layoutHeight() - l.baselineLayout) <= 2) {
        release();
      } else if (!l.releaseTimer) {
        l.releaseTimer = window.setTimeout(() => {
          if (lock === l && l.phase === 'closing') release();
        }, RELEASE_FALLBACK_MS);
      }
      return;
    }

    window.clearTimeout(l.predictTimer);
    window.clearTimeout(l.releaseTimer);
    l.releaseTimer = 0;
    if (l.phase !== 'open') l.phase = 'open';
    if (l.pendingKbTop !== null && Math.abs(l.pendingKbTop - kbTop) <= 2) return;
    l.pendingKbTop = kbTop;
    window.clearTimeout(l.settleTimer);
    l.settleTimer = window.setTimeout(() => {
      if (lock !== l || l.pendingKbTop === null) return;
      const settled = l.pendingKbTop;
      writeCachedKeyboardTop(settled);
      if (l.appliedKbTop === null || Math.abs(settled - l.appliedKbTop) > MIN_GEOMETRY_DELTA_PX) {
        applyGeometry(l, settled);
      }
    }, SETTLE_MS);
  };

  return {
    focusIn,
    sync,
    release,
    /** Есть ли сейчас зафиксированная шторка. */
    isLocked: () => lock !== null,
  };
}
