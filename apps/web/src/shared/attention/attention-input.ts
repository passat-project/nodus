/**
 * Фильтрация пользовательского ввода и типы снимка для модели внимания (#1516, #1844):
 * - типы `AttentionSnapshot` / `AttentionFlags` и инициализация снимка;
 * - отсечение кликов по рамке окна и одиночных модификаторов;
 * - распознавание живого движения мыши в активном окне (≥ 24 px, троттл 500 мс).
 */

/** Снимок входных сигналов модели внимания. */
export interface AttentionSnapshot {
  /** Вкладка видима (`document.visibilityState`). */
  visible: boolean;
  /** Окно браузера/оболочки в фокусе (`document.hasFocus()`/focus-blur). */
  focused: boolean;
  /** Оболочка не скрыта в трей (в браузере всегда true). */
  shellVisible: boolean;
  /** Оболочка не свёрнута и главное окно в фокусе (shell-focus). */
  shellFocused: boolean;
  /** Момент последнего осмысленного ввода (ms, Date.now; 0 — ввода ещё не было). */
  lastInputAt: number;
  /** Активность всего ПК от оболочки (`null` в браузере и старых оболочках, #1316). */
  systemActive: boolean | null;
  /** Сессия ОС заблокирована (`Win+L`) или RDP отключён (#1516). */
  systemLocked: boolean;
}

/** Производные флаги внимания пользователя. */
export interface AttentionFlags {
  windowAttentive: boolean;
  userActive: boolean;
  presenceActive: boolean;
}

/** Начальный снимок внимания при загрузке бандла (холодный старт с `lastInputAt: 0`). */
export function createInitialAttentionSnapshot(): AttentionSnapshot {
  if (typeof document === 'undefined') {
    return {
      visible: true,
      focused: false,
      shellVisible: true,
      shellFocused: true,
      lastInputAt: 0,
      systemActive: null,
      systemLocked: false,
    };
  }
  return {
    visible: document.visibilityState !== 'hidden',
    focused: document.hasFocus(),
    shellVisible: true,
    shellFocused: true,
    lastInputAt: 0,
    systemActive: null,
    systemLocked: false,
  };
}

/** Элементы рамки безрамочного окна, клик по которым НЕ означает чтение чата (#1516). */
const SHELL_WINDOW_CONTROL_SELECTOR = '[data-shell-window-control], [data-shell-drag-zone]';

/** Одиночные модификаторы и служебные клавиши, не считающиеся чтением (#1516). */
const IGNORED_KEYS = new Set(
  'Alt AltGraph CapsLock Control Meta NumLock ScrollLock Shift'.split(' '),
);

/** Минимальное смещение курсора (px) в активном окне, считающееся живым движением (#1844). */
export const POINTER_MOVE_MIN_DISTANCE_PX = 24;
/** Минимальный интервал между продлениями активности от движения мыши (мс). */
export const POINTER_MOVE_THROTTLE_MS = 500;

/** Проверяет, является ли DOM-событие осмысленным взаимодействием с контентом (#1516). */
export function isMeaningfulInput(event?: Event): boolean {
  if (!event) return true;
  if (
    (event.type === 'pointerdown' || event.type === 'touchstart') &&
    event.target instanceof Element &&
    event.target.closest(SHELL_WINDOW_CONTROL_SELECTOR) !== null
  ) {
    return false;
  }
  if (event.type === 'keydown' && 'key' in event) {
    const keyEvent = event as KeyboardEvent;
    if (IGNORED_KEYS.has(keyEvent.key) || keyEvent.altKey || keyEvent.metaKey) {
      return false;
    }
  }
  return true;
}

/** Трекер осознанного движения мыши с защитой от микровибрации и синтетики (#1844). */
export interface PointerMoveFilter {
  /** Возвращает `true`, если движение прошло порог дистанции и троттла. */
  accept(event: Event, now?: number): boolean;
  /** Сбрасывает опорную точку (при потере фокуса/внимания или в тестах). */
  reset(): void;
}

/** Адресная цель перехода по пуш-уведомлению (#1844): защищает прежнюю открытую беседу от фантомного прочтения. */
export interface PushOpenTarget {
  readonly conversationId: string;
  readonly threadRootId?: string | null;
}

/** Совпадает ли текущая беседа/тред с целью перехода по пуш-уведомлению (#1844). */
export function matchesPushOpenTarget(
  target: PushOpenTarget | null,
  conversationId: string,
  threadRootId: string | null = null,
): boolean {
  if (target === null) return true;
  return target.conversationId === conversationId && (target.threadRootId ?? null) === threadRootId;
}

/** Чистый расчёт производных флагов внимания по снимку и границе неактивности. */
export function computeAttentionFlags(
  state: AttentionSnapshot,
  needsInputAfterBlur: boolean,
  now: number,
  userActiveWindowMs: number,
  presenceActiveWindowMs: number,
): AttentionFlags {
  const windowAttentive =
    !state.systemLocked &&
    state.visible &&
    state.focused &&
    state.shellVisible &&
    state.shellFocused;
  const activeFor = now - state.lastInputAt;
  return {
    windowAttentive,
    userActive:
      windowAttentive &&
      state.systemActive !== false &&
      !needsInputAfterBlur &&
      state.lastInputAt > 0 &&
      activeFor <= userActiveWindowMs,
    presenceActive:
      state.systemActive !== null
        ? state.systemActive
        : !state.systemLocked &&
          state.visible &&
          state.shellVisible &&
          state.lastInputAt > 0 &&
          activeFor <= presenceActiveWindowMs,
  };
}

/** Вычисляет ближайшую задержку таймера истечения активности (`null` — таймер не нужен). */
export function computeNextExpiryDelay(
  state: AttentionSnapshot,
  needsInputAfterBlur: boolean,
  now: number,
  userActiveWindowMs: number,
  presenceActiveWindowMs: number,
): number | null {
  if (state.lastInputAt <= 0 || state.systemLocked) return null;
  const windowAttentive =
    state.visible && state.focused && state.shellVisible && state.shellFocused;
  const presenceVisible = state.systemActive === null && state.visible && state.shellVisible;
  let nextDelay: number | null = null;
  if (windowAttentive && !needsInputAfterBlur && state.systemActive !== false) {
    const remainingUser = state.lastInputAt + userActiveWindowMs - now;
    if (remainingUser >= 0) nextDelay = remainingUser + 1;
  }
  if (presenceVisible) {
    const remainingPresence = state.lastInputAt + presenceActiveWindowMs - now;
    if (remainingPresence >= 0) {
      const delay = remainingPresence + 1;
      nextDelay = nextDelay === null ? delay : Math.min(nextDelay, delay);
    }
  }
  return nextDelay;
}

/** Создаёт фильтр `pointermove`: первый кадр ставит якорь, смещение ≥ 24 px продлевает активность. */
export function createPointerMoveFilter(): PointerMoveFilter {
  let lastPos: { x: number; y: number } | null = null;
  let lastAcceptedAt = 0;

  return {
    accept(event: Event, now: number = Date.now()): boolean {
      // Синтетические события (`dispatchEvent`) не считаются живым движением мыши (ADR-0038, #1844).
      if (event.isTrusted === false) return false;
      if (!('clientX' in event) || !('clientY' in event)) return false;
      const mouse = event as PointerEvent;
      if (mouse.pointerType === 'touch') return false;
      const { clientX: x, clientY: y } = mouse;
      if (typeof x !== 'number' || typeof y !== 'number') return false;
      if (lastPos === null) {
        lastPos = { x, y };
        return false;
      }
      if (Math.hypot(x - lastPos.x, y - lastPos.y) < POINTER_MOVE_MIN_DISTANCE_PX) {
        return false;
      }
      lastPos = { x, y };
      if (now - lastAcceptedAt < POINTER_MOVE_THROTTLE_MS) return false;
      lastAcceptedAt = now;
      return true;
    },
    reset(): void {
      lastPos = null;
      lastAcceptedAt = 0;
    },
  };
}
