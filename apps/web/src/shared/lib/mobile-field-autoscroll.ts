import { BOTTOM_SHEET_SELECTOR, scrollFocusedFieldIntoView } from './mobile-field-scroll.js';

// Прокрутка поля к видимой зоне живёт в mobile-field-scroll.ts (I5); здесь — контроллер шторок.
export {
  BOTTOM_SHEET_SELECTOR,
  findScrollParent,
  scrollFocusedFieldIntoView,
} from './mobile-field-scroll.js';

/** Минимальный зазор от верха экрана до шторки, поднятой клавиатурой. */
const SAFE_TOP_PX = 12;
/** Высокая форма ужимается над клавиатурой, но не меньше этой высоты. */
const MIN_SHEET_HEIGHT_PX = 160;
/** Изменения клавиатуры меньше порога (полоса подсказок, дрожание замеров) шторку не двигают. */
const MIN_GEOMETRY_DELTA_PX = 10;
/** Сколько мс высота клавиатуры должна не меняться, прежде чем шторка к ней подстроится. */
const SETTLE_MS = 90;
/** Длительность доезда шторки (в такт анимации клавиатуры Android/iOS); после неё — автопрокрутка поля. */
const MOVE_MS = 220;
/** Предел ожидания возврата нижней панели браузера после скрытия клавиатуры. */
const RELEASE_MAX_MS = 700;
/** Если клавиатура так и не появилась после тапа (физическая клавиатура), снимаем предсказание. */
const PREDICT_TIMEOUT_MS = 900;
/** Оценка верхней кромки клавиатуры до первого замера (доля высоты экрана). */
const DEFAULT_KEYBOARD_TOP_RATIO = 0.56;
/** Плавный доезд по кривой, близкой к анимации клавиатуры Android/iOS. */
const MOVE_EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
const MOVE_TRANSITION = `translate ${MOVE_MS}ms ${MOVE_EASE}, height ${MOVE_MS}ms ${MOVE_EASE}`;

/** Свойства инлайн-стиля, которые контроллер временно перехватывает у шторки. */
const LOCKED_PROPS = ['top', 'bottom', 'height', 'max-height', 'translate', 'transition'] as const;

/** Ключ кэша верхней кромки клавиатуры: размер экрана + ориентация. */
function keyboardCacheKey(): string {
  const portrait = window.innerHeight >= window.innerWidth ? 'p' : 'l';
  return `nodus-kb-top:${window.screen?.width ?? 0}x${window.screen?.height ?? 0}:${portrait}`;
}

/** Читает запомненную верхнюю кромку клавиатуры (px от верха экрана). */
function readCachedKeyboardTop(): number | null {
  try {
    const value = Number(window.localStorage.getItem(keyboardCacheKey()) ?? Number.NaN);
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

/** Состояние шторки на время сеанса клавиатуры. */
interface SheetLock {
  /** Позиционируемый элемент (обёртка Radix у поповеров-шторок, иначе сама шторка). */
  el: HTMLElement;
  /** Верх и высота шторки в покое (до клавиатуры), экранные px. */
  screenTop: number;
  height: number;
  /** Высота layout viewport до тапа — по её возврату панель браузера вернулась. */
  baselineLayout: number;
  prevStyle: Record<string, [string, string]>;
  /** Применённая верхняя кромка клавиатуры (`null` — шторка в покое). */
  appliedKbTop: number | null;
  phase: 'predicted' | 'open' | 'closing';
  pendingKbTop: number | null;
  timers: Set<number>;
  settleTimer: number;
}

/** Окружение контроллера: высота layout viewport и пан visualViewport. */
export interface SheetKeyboardEnv {
  layoutHeight: () => number;
  pan: () => number;
}

const browserEnv: SheetKeyboardEnv = {
  layoutHeight: () => document.documentElement.clientHeight || window.innerHeight,
  pan: () => window.visualViewport?.offsetTop ?? 0,
};

/**
 * Контроллер нижних шторок при клавиатуре (#1283) — модель нативных приложений (Битрикс24):
 * клавиатура ТОЛКАЕТ шторку вверх — её низ встаёт ровно на кромку клавиатуры; высокая форма
 * ужимается до места над клавиатурой; активное поле прокручивается в видимую зону тела формы.
 *
 * Причина прежних скачков — браузер сам двигал всё, что прижато к низу экрана: панель
 * Яндекс.Браузера прячется и возвращается, Chromium на Android отдаёт промежуточные «перелёты»
 * высоты, а поле под клавиатурой браузер «показывает», сдвигая страницу. Поэтому на время
 * сеанса клавиатуры шторка позиционируется ТОЛЬКО контроллером: прибита по верху в пикселях
 * (изменения низа страницы её не трогают), движется одним плавным доездом — сразу по тапу,
 * по запомненной высоте клавиатуры (поле ещё до клавиатуры оказывается над ней, браузеру
 * нечего сдвигать), а новые замеры применяются, только когда устоялись.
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

  const clearTimers = (l: SheetLock) => {
    for (const id of l.timers) window.clearTimeout(id);
    l.timers.clear();
    window.clearTimeout(l.settleTimer);
  };

  /** Полностью возвращает шторке её стили. */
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
  };

  const set = (l: SheetLock, prop: string, value: string) =>
    l.el.style.setProperty(prop, value, 'important');

  /** Компенсация пана visualViewport (мгновенно): шторка остаётся на своей экранной позиции. */
  const applyTop = (l: SheetLock) => set(l, 'top', `${Math.round(l.screenTop + env.pan())}px`);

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

  /** Ставит шторку над клавиатурой с кромкой `kbTop` (экранные px) или возвращает в покой. */
  const applyGeometry = (l: SheetLock, kbTop: number | null) => {
    l.appliedKbTop = kbTop;
    applyTop(l);
    let top = l.screenTop;
    let height = l.height;
    if (kbTop !== null) {
      const available = kbTop - SAFE_TOP_PX;
      if (l.height <= available) {
        top = Math.min(l.screenTop, kbTop - l.height);
      } else {
        height = Math.max(MIN_SHEET_HEIGHT_PX, available);
        top = kbTop - height;
      }
    }
    set(l, 'translate', `0 ${Math.round(top - l.screenTop)}px`);
    set(l, 'height', `${Math.round(height)}px`);
    if (kbTop !== null) scrollActiveField(l, MOVE_MS + 20);
  };

  /** Прибивает шторку по верху в пикселях экрана (до выезда клавиатуры и панели браузера). */
  const freeze = (sheet: HTMLElement): SheetLock | null => {
    const el = sheet.closest<HTMLElement>('[data-radix-popper-content-wrapper]') ?? sheet;
    // offsetTop/offsetHeight не учитывают transform (анимация выезда, свайп) — «чистая» геометрия.
    const height = el.offsetHeight;
    if (height <= 0) return null;
    const prevStyle: Record<string, [string, string]> = {};
    for (const prop of LOCKED_PROPS) {
      prevStyle[prop] = [el.style.getPropertyValue(prop), el.style.getPropertyPriority(prop)];
    }
    const l: SheetLock = {
      el,
      screenTop: el.offsetTop - env.pan(),
      height,
      baselineLayout: env.layoutHeight(),
      prevStyle,
      appliedKbTop: null,
      phase: 'predicted',
      pendingKbTop: null,
      timers: new Set(),
      settleTimer: 0,
    };
    set(l, 'transition', 'none');
    set(l, 'bottom', 'auto');
    set(l, 'max-height', 'none');
    set(l, 'height', `${height}px`);
    set(l, 'translate', '0 0');
    applyTop(l);
    // Фиксируем стартовый кадр до старта transition: без reflow браузер переходил напрямую
    // от height: auto / translate: none к целевым значениям без анимации (резкий скачок
    // на первом тапе и мигание футера, #1283).
    void el.offsetHeight;
    set(l, 'transition', MOVE_TRANSITION);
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
        if (back || waited + MOVE_MS >= RELEASE_MAX_MS) release();
        else releaseWhenSettled(l, waited + MOVE_MS);
      },
      MOVE_MS + 20,
    );
  };

  /** Тап по полю внутри шторки: фиксируем её и сразу поднимаем над ожидаемой клавиатурой. */
  const focusIn = (field: HTMLElement, keyboardOpen: boolean, kbTopNow: number | null) => {
    const sheet = field.closest<HTMLElement>(BOTTOM_SHEET_SELECTOR);
    if (!sheet || field.closest('[data-mobile-keyboard-safe]')) return;
    const host = sheet.closest<HTMLElement>('[data-radix-popper-content-wrapper]') ?? sheet;
    if (lock && lock.el !== host) release();

    if (lock) {
      // Повторный тап в той же шторке: клавиатура стоит — только докручиваем поле;
      // клавиатура скрыта — снова поднимаем шторку одним доездом.
      clearTimers(lock);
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
      if (l.phase !== 'open') return; // клавиатура ещё выезжает (предсказание) или уже закрываемся
      l.phase = 'closing';
      window.clearTimeout(l.settleTimer);
      l.pendingKbTop = null;
      applyGeometry(l, null);
      releaseWhenSettled(l);
      return;
    }

    if (l.phase !== 'open') {
      clearTimers(l);
      l.phase = 'open';
    }
    if (l.pendingKbTop !== null && Math.abs(l.pendingKbTop - kbTop) <= 2) return;
    l.pendingKbTop = kbTop;
    window.clearTimeout(l.settleTimer);
    l.settleTimer = window.setTimeout(() => {
      if (lock !== l || l.pendingKbTop === null || l.phase !== 'open') return;
      const settled = l.pendingKbTop;
      writeCachedKeyboardTop(settled);
      if (l.appliedKbTop === null || Math.abs(settled - l.appliedKbTop) > MIN_GEOMETRY_DELTA_PX) {
        applyGeometry(l, settled);
      } else {
        // Шторка уже стоит где надо (предсказание сбылось) — только докручиваем поле.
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
