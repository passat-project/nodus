import {
  BOTTOM_SHEET_SELECTOR,
  captureStyle,
  readCachedKeyboardTop,
  restoreStyle,
  scrollFocusedFieldIntoView,
  writeCachedKeyboardTop,
  type SheetKeyboardEnv,
  type SheetLock,
} from './mobile-field-scroll.js';

// Прокрутка поля к видимой зоне и утилиты живут в mobile-field-scroll.ts (I5); здесь — контроллер шторок.
export {
  BOTTOM_SHEET_SELECTOR,
  findScrollParent,
  scrollFocusedFieldIntoView,
  type SheetKeyboardEnv,
} from './mobile-field-scroll.js';

/** Минимальный зазор от верха экрана до шторки, поднятой клавиатурой. */
const SAFE_TOP_PX = 12;
/** Высокая форма ужимается над клавиатурой, но не меньше этой высоты. */
const MIN_SHEET_HEIGHT_PX = 160;
/** Изменения клавиатуры меньше порога (полоса подсказок, дрожание замеров) шторку не двигают. */
const MIN_GEOMETRY_DELTA_PX = 10;
/** Сколько мс высота клавиатуры должна не меняться при опускании вниз, прежде чем шторка подстроится. */
const SETTLE_MS = 90;
/** Длительность быстрого подъёма вверх (опережает выезд клавиатуры, чтобы кнопка не уходила под неё). */
const MOVE_UP_MS = 140;
/** Длительность плавного возврата вниз при скрытии клавиатуры. */
const MOVE_DOWN_MS = 220;
/** Предел ожидания возврата нижней панели браузера после скрытия клавиатуры. */
const RELEASE_MAX_MS = 700;
/** Если клавиатура так и не появилась после тапа (физическая клавиатура), снимаем предсказание. */
const PREDICT_TIMEOUT_MS = 900;
/** Оценка верхней кромки клавиатуры до первого замера (доля высоты экрана). */
const DEFAULT_KEYBOARD_TOP_RATIO = 0.56;
/** Быстрый старт вверх (к 50ms ~75% пути — клавиатура не накрывает футер) и мягкий спуск. */
const MOVE_UP_EASE = 'cubic-bezier(0.16, 1, 0.3, 1)';
const MOVE_DOWN_EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
const moveTr = (prop: 'translate' | 'transform', up: boolean) =>
  `${prop} ${up ? MOVE_UP_MS : MOVE_DOWN_MS}ms ${up ? MOVE_UP_EASE : MOVE_DOWN_EASE}`;

/** Свойства инлайн-стиля, которые контроллер временно перехватывает у шторки и её футера. */
const LOCKED_PROPS = ['top', 'bottom', 'height', 'max-height', 'translate', 'transition'] as const;
const FOOTER_LOCKED_PROPS = ['transform', 'transition', 'z-index'] as const;
const FOOTER_SELECTOR = '[data-slot="dialog-footer"], [data-sheet-footer]';

const browserEnv: SheetKeyboardEnv = {
  layoutHeight: () => document.documentElement.clientHeight || window.innerHeight,
  pan: () => window.visualViewport?.offsetTop ?? 0,
};

/**
 * Контроллер нижних шторок при клавиатуре (#1283) — модель нативных приложений (Битрикс24):
 * клавиатура плавно толкает шторку вверх, высокая форма ужимается до места над клавиатурой,
 * а активное поле прокручивается в видимую зону тела формы.
 *
 * Кнопка в футере («Создать» и т.п.) поднимается ТОЛЬКО на GPU (`translate` шторки + `transform`
 * футера, без `height`-анимации на CPU и без `clip-path`, обрезавшего кнопку): она остаётся
 * видимой на каждом кадре пути, а по завершении движения `height` фиксируется с нулевым сдвигом
 * (`0px`) для честного скролла тела формы.
 */
export function createSheetKeyboardController(env: SheetKeyboardEnv = browserEnv) {
  let lock: SheetLock | null = null;

  const later = (l: SheetLock, fn: () => void, ms: number) => {
    const id = window.setTimeout(() => {
      l.timers.delete(id);
      fn();
    }, ms);
    l.timers.add(id);
  };

  /** Очищает таймеры фазы (predictTimeout / release / autoscroll), не трогая `commitTimer`. */
  const clearPhaseTimers = (l: SheetLock) => {
    for (const id of l.timers) window.clearTimeout(id);
    l.timers.clear();
    window.clearTimeout(l.settleTimer);
  };

  const set = (el: HTMLElement, prop: string, value: string) =>
    el.style.setProperty(prop, value, 'important');

  /** Сбрасывает временный GPU-сдвиг футера, оставляя его на своей честной позиции внизу формы. */
  const restoreFooter = (l: SheetLock) => {
    if (l.footer) restoreStyle(l.footer, FOOTER_LOCKED_PROPS, l.prevFooterStyle);
  };

  /** Полностью возвращает шторке и её футеру исходные стили. */
  const release = () => {
    const l = lock;
    if (!l) return;
    lock = null;
    clearPhaseTimers(l);
    window.clearTimeout(l.commitTimer);
    restoreStyle(l.el, LOCKED_PROPS, l.prevStyle);
    restoreFooter(l);
  };

  /** Компенсация пана visualViewport (мгновенно): шторка остаётся на своей экранной позиции. */
  const applyTop = (l: SheetLock) => set(l.el, 'top', `${Math.round(l.screenTop + env.pan())}px`);

  /** Прокручивает активное поле в видимую зону, когда доезд шторки закончился. */
  const scrollActiveField = (l: SheetLock, delay: number) => {
    later(
      l,
      () => {
        const active = document.activeElement;
        if (lock !== l || l.appliedKbTop === null || !(active instanceof HTMLElement)) return;
        if (!l.el.contains(active)) return;
        scrollFocusedFieldIntoView(active, { visibleBottom: l.appliedKbTop + env.pan() });
      },
      delay,
    );
  };

  /** Выставляет стартовый GPU-сдвиг футера без transition (для бесшовного старта движения). */
  const primeFooter = (footer: HTMLElement, liftPx: number) => {
    set(footer, 'transition', 'none');
    set(footer, 'z-index', '5');
    set(footer, 'transform', `translate3d(0, ${-liftPx}px, 0)`);
  };

  /**
   * Ставит шторку над клавиатурой с кромкой `kbTop` (экранные px) или возвращает в покой.
   * При изменении высоты делает чистый GPU-переход: верх едет через `translate`, футер — через
   * `transform` (ничем не обрезается), а по окончании движения `height` фиксируется с 0px сдвигом.
   */
  const applyGeometry = (l: SheetLock, kbTop: number | null) => {
    l.appliedKbTop = kbTop;
    applyTop(l);
    window.clearTimeout(l.commitTimer);

    let top = l.screenTop;
    let nextHeight = l.height;
    if (kbTop !== null) {
      const available = kbTop - SAFE_TOP_PX;
      if (l.height <= available) {
        top = Math.min(l.screenTop, kbTop - l.height);
      } else {
        nextHeight = Math.max(MIN_SHEET_HEIGHT_PX, available);
        top = kbTop - nextHeight;
      }
    }

    const targetRounded = Math.round(nextHeight);
    l.targetHeight = targetRounded;
    const translateValue = `0 ${Math.round(top - l.screenTop)}px`;
    const movingUp = kbTop !== null;
    const moveMs = movingUp ? MOVE_UP_MS : MOVE_DOWN_MS;
    const sheetTr = moveTr('translate', movingUp);
    const footerTr = moveTr('transform', movingUp);

    // Высота уже совпадает с DOM — едет только шторка целиком (чистый GPU `translate`).
    if (targetRounded === l.domHeight) {
      set(l.el, 'transition', sheetTr);
      set(l.el, 'translate', translateValue);
      if (l.footer?.style.getPropertyValue('transform')) {
        set(l.footer, 'transition', footerTr);
        set(l.footer, 'transform', 'translate3d(0, 0px, 0)');
        l.commitTimer = window.setTimeout(() => {
          if (lock === l) restoreFooter(l);
        }, moveMs + 16);
      }
      if (kbTop !== null) scrollActiveField(l, moveMs + 20);
      return;
    }

    // При расширении DOM заранее держим футер на текущей позиции (0px сдвига), затем опускаем на GPU.
    if (targetRounded > l.domHeight) {
      const startLift = targetRounded - l.domHeight;
      set(l.el, 'transition', 'none');
      set(l.el, 'height', `${targetRounded}px`);
      l.domHeight = targetRounded;
      if (l.footer) primeFooter(l.footer, startLift);
      void l.el.offsetHeight;
    } else if (l.footer && !l.footer.style.getPropertyValue('transform')) {
      primeFooter(l.footer, 0);
      void l.footer.offsetHeight;
    }

    const endLift = l.domHeight - targetRounded;
    set(l.el, 'transition', sheetTr);
    set(l.el, 'translate', translateValue);
    if (l.footer) {
      set(l.footer, 'transition', footerTr);
      set(l.footer, 'transform', `translate3d(0, ${-endLift}px, 0)`);
    }

    // По завершении GPU-движения фиксируем честную высоту в DOM со сдвигом 0px.
    l.commitTimer = window.setTimeout(() => {
      if (lock !== l) return;
      if (l.domHeight !== l.targetHeight) {
        set(l.el, 'transition', 'none');
        set(l.el, 'height', `${l.targetHeight}px`);
        l.domHeight = l.targetHeight;
      }
      restoreFooter(l);
      void l.el.offsetHeight;
      set(l.el, 'transition', moveTr('translate', false));
      if (l.appliedKbTop !== null) scrollActiveField(l, 0);
    }, moveMs + 16);
  };

  /** Прибивает шторку по верху в пикселях экрана (до выезда клавиатуры и панели браузера). */
  const freeze = (sheet: HTMLElement): SheetLock | null => {
    const el = sheet.closest<HTMLElement>('[data-radix-popper-content-wrapper]') ?? sheet;
    const height = el.offsetHeight;
    if (height <= 0) return null;
    const rounded = Math.round(height);
    const footer = el.querySelector<HTMLElement>(FOOTER_SELECTOR);
    const l: SheetLock = {
      el,
      footer,
      screenTop: el.offsetTop - env.pan(),
      height,
      domHeight: rounded,
      targetHeight: rounded,
      baselineLayout: env.layoutHeight(),
      prevStyle: captureStyle(el, LOCKED_PROPS),
      prevFooterStyle: footer ? captureStyle(footer, FOOTER_LOCKED_PROPS) : {},
      appliedKbTop: null,
      phase: 'predicted',
      pendingKbTop: null,
      timers: new Set(),
      settleTimer: 0,
      commitTimer: 0,
    };
    set(el, 'transition', 'none');
    set(el, 'bottom', 'auto');
    set(el, 'max-height', 'none');
    set(el, 'height', `${rounded}px`);
    set(el, 'translate', '0 0');
    applyTop(l);
    void el.offsetHeight;
    set(el, 'transition', moveTr('translate', true));
    return l;
  };

  /** Ожидаемая верхняя кромка клавиатуры: из кэша или оценка по высоте экрана. */
  const predictKbTop = (): number =>
    readCachedKeyboardTop() ?? Math.round(env.layoutHeight() * DEFAULT_KEYBOARD_TOP_RATIO);

  /** Отпускает шторку после доезда в покой и возврата панели браузера (или по пределу ожидания). */
  const releaseWhenSettled = (l: SheetLock, waited = 0) => {
    later(
      l,
      () => {
        if (lock !== l || l.phase !== 'closing') return;
        const back = Math.abs(env.layoutHeight() - l.baselineLayout) <= 2;
        if (back || waited + MOVE_DOWN_MS >= RELEASE_MAX_MS) release();
        else releaseWhenSettled(l, waited + MOVE_DOWN_MS);
      },
      MOVE_DOWN_MS + 32,
    );
  };

  /** Тап по полю внутри шторки: фиксируем её и сразу поднимаем над ожидаемой клавиатурой. */
  const focusIn = (field: HTMLElement, keyboardOpen: boolean, kbTopNow: number | null) => {
    const sheet = field.closest<HTMLElement>(BOTTOM_SHEET_SELECTOR);
    if (!sheet || field.closest('[data-mobile-keyboard-safe]')) return;
    const host = sheet.closest<HTMLElement>('[data-radix-popper-content-wrapper]') ?? sheet;
    if (lock && lock.el !== host) release();

    if (lock) {
      clearPhaseTimers(lock);
      if (keyboardOpen && kbTopNow !== null) {
        lock.phase = 'open';
        if (lock.appliedKbTop === null) applyGeometry(lock, kbTopNow);
        else scrollActiveField(lock, 0);
      } else {
        lock.phase = 'predicted';
        applyGeometry(lock, predictKbTop());
        armPredictTimeout(lock);
      }
      return;
    }

    const l = freeze(sheet);
    if (!l) return;
    lock = l;
    if (keyboardOpen && kbTopNow !== null) {
      l.phase = 'open';
      applyGeometry(l, kbTopNow);
      return;
    }
    applyGeometry(l, predictKbTop());
    armPredictTimeout(l);
  };

  /** Снимает предсказанный подъём, если клавиатура так и не появилась. */
  const armPredictTimeout = (l: SheetLock) => {
    later(
      l,
      () => {
        if (lock !== l || l.phase !== 'predicted') return;
        l.phase = 'closing';
        applyGeometry(l, null);
        releaseWhenSettled(l);
      },
      PREDICT_TIMEOUT_MS,
    );
  };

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
      if (l.phase !== 'open') return;
      l.phase = 'closing';
      window.clearTimeout(l.settleTimer);
      l.pendingKbTop = null;
      applyGeometry(l, null);
      releaseWhenSettled(l);
      return;
    }

    if (l.phase !== 'open') {
      clearPhaseTimers(l);
      l.phase = 'open';
    }
    if (l.pendingKbTop !== null && Math.abs(l.pendingKbTop - kbTop) <= 2) return;
    l.pendingKbTop = kbTop;
    window.clearTimeout(l.settleTimer);
    // При росте клавиатуры вверх (полоса подсказок) поднимаем сразу без 90ms паузы.
    if (l.appliedKbTop !== null && kbTop < l.appliedKbTop - MIN_GEOMETRY_DELTA_PX) {
      applyGeometry(l, kbTop);
    }
    l.settleTimer = window.setTimeout(() => {
      if (lock !== l || l.pendingKbTop === null || l.phase !== 'open') return;
      const settled = l.pendingKbTop;
      writeCachedKeyboardTop(settled);
      if (l.appliedKbTop === null || Math.abs(settled - l.appliedKbTop) > MIN_GEOMETRY_DELTA_PX) {
        applyGeometry(l, settled);
      } else {
        scrollActiveField(l, 0);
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
