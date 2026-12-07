/** Сохранённые инлайн-стили элемента (`[значение, приоритет]`). */
export type SavedStyle = Record<string, [string, string]>;

/** Состояние шторки на время сеанса экранной клавиатуры (#1283). */
export interface SheetLock {
  /** Позиционируемый элемент (обёртка Radix у поповеров-шторок, иначе сама шторка). */
  el: HTMLElement;
  /** Нижний футер действий внутри шторки (если есть) — поднимается синхронно на GPU. */
  footer: HTMLElement | null;
  /** Верх и исходная высота шторки в покое (до клавиатуры), экранные px. */
  screenTop: number;
  height: number;
  /** Фактическая высота, стоящая сейчас в `el.style.height` (обновляется только при фиксации). */
  domHeight: number;
  /** Целевая высота, к которой сейчас идёт или уже пришёл футер. */
  targetHeight: number;
  /** Высота layout viewport до тапа — по её возврату панель браузера вернулась. */
  baselineLayout: number;
  prevStyle: SavedStyle;
  prevFooterStyle: SavedStyle;
  /** Применённая верхняя кромка клавиатуры (`null` — шторка в покое). */
  appliedKbTop: number | null;
  phase: 'predicted' | 'open' | 'closing';
  pendingKbTop: number | null;
  timers: Set<number>;
  settleTimer: number;
  /** Отдельный таймер фиксации `height` после GPU-доезда — не сбрасывается при смене `predicted → open`. */
  commitTimer: number;
}

/** Окружение контроллера: высота layout viewport и пан visualViewport. */
export interface SheetKeyboardEnv {
  layoutHeight: () => number;
  pan: () => number;
}

/** Сохраняет текущие инлайн-свойства элемента для точного восстановления при отпускании. */
export function captureStyle(el: HTMLElement, props: readonly string[]): SavedStyle {
  const saved: SavedStyle = {};
  for (const prop of props) {
    saved[prop] = [el.style.getPropertyValue(prop), el.style.getPropertyPriority(prop)];
  }
  return saved;
}

/** Восстанавливает сохранённые инлайн-свойства элемента. */
export function restoreStyle(el: HTMLElement, props: readonly string[], saved: SavedStyle): void {
  for (const prop of props) {
    el.style.removeProperty(prop);
    const [value, priority] = saved[prop] ?? ['', ''];
    if (value) el.style.setProperty(prop, value, priority);
  }
}

/** Ключ кэша верхней кромки клавиатуры: размер экрана + ориентация. */
function keyboardCacheKey(): string {
  const portrait = window.innerHeight >= window.innerWidth ? 'p' : 'l';
  return `nodus-kb-top:${window.screen?.width ?? 0}x${window.screen?.height ?? 0}:${portrait}`;
}

/** Читает запомненную верхнюю кромку клавиатуры (px от верха экрана). */
export function readCachedKeyboardTop(): number | null {
  try {
    const value = Number(window.localStorage.getItem(keyboardCacheKey()) ?? Number.NaN);
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

/** Запоминает устоявшуюся верхнюю кромку клавиатуры. */
export function writeCachedKeyboardTop(value: number): void {
  try {
    window.localStorage.setItem(keyboardCacheKey(), String(Math.round(value)));
  } catch {
    /* приватный режим без localStorage — работаем без кэша */
  }
}

/** Комфортный запас (px) сверху и снизу вокруг сфокусированного поля ввода. */
const TOP_MARGIN_PX = 20;
/** Запас над клавиатурой/футером; используется и контроллером шторок. */
export const BOTTOM_MARGIN_PX = 24;

/** Селектор всех нижних мобильных слайдеров/шторок, которые не должны прыгать при клавиатуре (#1283). */
export const BOTTOM_SHEET_SELECTOR =
  '[data-mobile-form],[data-mobile-form-actions],[data-slot="sheet-content"][data-side="bottom"],[data-mobile-sheet="true"]';

/**
 * Находит контейнер, который надо прокрутить к полю (не `html`/`body`).
 * Внутри формы/шторки это всегда её тело `[data-mobile-form-body]`: у поля описания свой
 * внутренний скролл редактора, и раньше прокручивался он, а не форма — поле оставалось под
 * клавиатурой (#1283). Вне форм — ближайший реально прокручиваемый предок.
 */
export function findScrollParent(field: HTMLElement): HTMLElement | null {
  const body = field.closest<HTMLElement>('[data-mobile-form-body]');
  if (body) return body;
  for (let el = field.parentElement; el; el = el.parentElement) {
    if (el === document.body || el === document.documentElement) break;
    const style = window.getComputedStyle(el);
    const scrollableY = style.overflowY === 'auto' || style.overflowY === 'scroll';
    if (scrollableY && el.scrollHeight > el.clientHeight + 2) return el;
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
 * Плавно прокручивает ближайший внутренний контейнер формы/карточки так, чтобы
 * активное поле ввода (вместе с его `<label>`) не перекрывалось экранной клавиатурой
 * и липким футером действий (#1283).
 * - `visibleBottom` — нижняя видимая кромка в клиентских координатах (иначе — из visualViewport);
 * - `offsetY` — на сколько px шторка ещё сдвинется (идущая анимация подъёма), чтобы целиться в итог.
 * Композер чата (`[data-mobile-keyboard-safe]`) приклеен к низу сам — не трогаем.
 */
export function scrollFocusedFieldIntoView(
  field: HTMLElement,
  opts: { visibleBottom?: number; offsetY?: number } = {},
): boolean {
  if (!field.isConnected || field.closest('[data-mobile-keyboard-safe]')) return false;

  const offsetY = opts.offsetY ?? 0;
  const target = field.closest<HTMLElement>('label') ?? field;
  const rawRect = target.getBoundingClientRect();
  if (rawRect.height <= 0) return false;
  const targetTop = rawRect.top + offsetY;
  const targetBottom = rawRect.bottom + offsetY;

  const vv = window.visualViewport;
  const viewportTop = vv ? vv.offsetTop : 0;
  const viewportBottom = opts.visibleBottom ?? (vv ? vv.offsetTop + vv.height : window.innerHeight);
  const container = findScrollParent(field);

  if (!container) {
    // Внутри фиксированной шторки никогда не вызываем window-level scrollIntoView —
    // иначе браузер панит весь visualViewport, вызывая визуальный скачок.
    if (field.closest(BOTTOM_SHEET_SELECTOR)) return false;
    if (targetBottom > viewportBottom - BOTTOM_MARGIN_PX || targetTop < viewportTop) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
      return true;
    }
    return false;
  }

  const containerRect = container.getBoundingClientRect();
  const visibleTop = Math.max(containerRect.top + offsetY, viewportTop) + TOP_MARGIN_PX;
  const footerTop = stickyFooterTop(container);
  const hardBottom = Math.min(
    containerRect.bottom + offsetY,
    viewportBottom,
    footerTop !== null ? footerTop + offsetY : Number.POSITIVE_INFINITY,
  );
  const visibleBottom = hardBottom - BOTTOM_MARGIN_PX;

  // Поле вместе с подписью уже целиком в видимой зоне — не дёргаем скролл.
  if (targetTop >= visibleTop && targetBottom <= visibleBottom) {
    return false;
  }

  let delta = 0;
  if (targetBottom > visibleBottom) {
    // Поднимаем поле над клавиатурой/футером, не уводя его верх выше visibleTop.
    const maxPushUp = Math.max(0, targetTop - visibleTop);
    delta = Math.min(targetBottom - visibleBottom, maxPushUp);
  } else if (targetTop < visibleTop) {
    delta = targetTop - visibleTop;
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
