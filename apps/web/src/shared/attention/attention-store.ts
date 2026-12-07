/**
 * Единый источник «внимание пользователя» (#770, ADR-0038): один ответ на вопрос
 * «человек действительно смотрит?» для квитанций прочтения, попапов и догона ленты.
 *
 * Три уровня (внешняя сверка — Telegram/Element/Cinny/TalkJS, #770):
 *  - `windowAttentive` = вкладка видима + окно и оболочка в фокусе (не свёрнута, не трей);
 *  - `userActive` = `windowAttentive` + ввод в окне за 30 с — право ставить «прочитано»;
 *  - `presenceActive` = в оболочке (#1316) — системная активность всего ПК (`systemActive`,
 *    5 мин простоя ОС / мгновенный away при `Win+L`); в браузере и старых оболочках
 *    (`systemActive === null`, #772) — приложение видимо + ввод за 5 мин.
 *
 * Возврат фокуса считается активностью; стор без React, слушатели passive.
 */

/** Окно «пользователь действует»: ввод не старше 30 с. */
export const USER_ACTIVE_WINDOW_MS = 30_000;
/** Окно присутствия («отошёл»): ввод не старше 5 мин (#772). */
export const PRESENCE_ACTIVE_WINDOW_MS = 5 * 60_000;
/** Троттл `pointermove`: движение мыши не чаще раза в секунду. */
export const POINTER_MOVE_THROTTLE_MS = 1_000;

export interface AttentionSnapshot {
  /** Вкладка видима (`document.visibilityState`). */
  visible: boolean;
  /** Окно браузера/оболочки в фокусе (`document.hasFocus()`/focus-blur). */
  focused: boolean;
  /** Оболочка не скрыта в трей (в браузере всегда true). */
  shellVisible: boolean;
  /** Оболочка не свёрнута и главное окно в фокусе (shell-focus). */
  shellFocused: boolean;
  /** Момент последнего замеченного ввода (ms, Date.now). */
  lastInputAt: number;
  /** Активность всего ПК от оболочки (`null` в браузере и старых оболочках, #1316). */
  systemActive: boolean | null;
}

export interface AttentionFlags {
  windowAttentive: boolean;
  userActive: boolean;
  presenceActive: boolean;
}

type Listener = () => void;

const listeners = new Set<Listener>();
let started = false;
let expiryTimer: ReturnType<typeof setTimeout> | null = null;
let lastNotified: AttentionFlags;

function initialSnapshot(): AttentionSnapshot {
  if (typeof document === 'undefined') {
    return {
      visible: true,
      focused: false,
      shellVisible: true,
      shellFocused: true,
      lastInputAt: 0,
      systemActive: null,
    };
  }
  const focused = document.hasFocus();
  return {
    visible: document.visibilityState !== 'hidden',
    focused,
    shellVisible: true,
    shellFocused: true,
    // Открытие/возврат в приложение — действие пользователя: окно, которое
    // уже в фокусе в момент старта, считаем активностью (иначе первые 30 с
    // не читались бы вообще).
    lastInputAt: focused ? Date.now() : 0,
    systemActive: null,
  };
}

let state: AttentionSnapshot = initialSnapshot();

/** Текущий снимок внимания (без производных флагов). */
export function getAttention(): AttentionSnapshot {
  return state;
}

/** Производные флаги на момент `now` (Date.now по умолчанию). */
export function attentionFlags(now: number = Date.now()): AttentionFlags {
  const windowAttentive =
    state.visible && state.focused && state.shellVisible && state.shellFocused;
  const activeFor = now - state.lastInputAt;
  return {
    windowAttentive,
    userActive: windowAttentive && activeFor <= USER_ACTIVE_WINDOW_MS,
    presenceActive:
      state.systemActive !== null
        ? state.systemActive
        : state.visible && state.shellVisible && activeFor <= PRESENCE_ACTIVE_WINDOW_MS,
  };
}

/** Окно на виду: вкладка, фокус окна и оболочки, не трей. */
export function isWindowAttentive(now: number = Date.now()): boolean {
  return attentionFlags(now).windowAttentive;
}

/** Право ставить «прочитано»: окно на виду + ввод за последние 30 с. */
export function isUserActive(now: number = Date.now()): boolean {
  return attentionFlags(now).userActive;
}

/** Присутствие («отошёл» — #772, #1316): в оболочке — активность ПК, иначе видимо + ввод за 5 мин. */
export function isPresenceActive(now: number = Date.now()): boolean {
  return attentionFlags(now).presenceActive;
}

lastNotified = attentionFlags();
// Активность истекает сама по себе — будильник ставится и на холодном старте.
scheduleExpiry();

/** Подписка на переходы `windowAttentive`/`userActive`/`presenceActive` (не каждый ввод). */
export function subscribeAttention(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * Планирует ближайшую будущую границу истечения активности без новых событий:
 * 30 с (`userActive`) — при `windowAttentive`; 5 мин (`presenceActive`, #772) —
 * при видимом приложении (`visible && shellVisible`, фокус не требуется).
 */
function scheduleExpiry(): void {
  if (expiryTimer !== null) {
    clearTimeout(expiryTimer);
    expiryTimer = null;
  }
  const now = Date.now();
  const windowAttentive =
    state.visible && state.focused && state.shellVisible && state.shellFocused;
  const presenceVisible = state.systemActive === null && state.visible && state.shellVisible;
  let nextDelay: number | null = null;
  if (windowAttentive) {
    const remainingUser = state.lastInputAt + USER_ACTIVE_WINDOW_MS - now;
    if (remainingUser >= 0) {
      nextDelay = remainingUser + 1;
    }
  }
  if (presenceVisible) {
    const remainingPresence = state.lastInputAt + PRESENCE_ACTIVE_WINDOW_MS - now;
    if (remainingPresence >= 0) {
      const delay = remainingPresence + 1;
      nextDelay = nextDelay === null ? delay : Math.min(nextDelay, delay);
    }
  }
  if (nextDelay !== null) {
    expiryTimer = setTimeout(refresh, nextDelay);
  }
}

/** Пересчитывает будильник и уведомляет подписчиков только при смене флагов внимания. */
function refresh(): void {
  scheduleExpiry();
  const next = attentionFlags();
  if (
    next.windowAttentive === lastNotified.windowAttentive &&
    next.userActive === lastNotified.userActive &&
    next.presenceActive === lastNotified.presenceActive
  ) {
    return;
  }
  lastNotified = next;
  for (const fn of [...listeners]) fn();
}

function commit(patch: Partial<AttentionSnapshot>, activity = false): void {
  state = {
    ...state,
    ...patch,
    ...(activity ? { lastInputAt: Date.now() } : {}),
  };
  refresh();
}

/** Видимость/фокус оболочки — от моста (в браузере остаются true).
 *
 *  Возврат из трея/возврат фокуса = пользователь вернулся и смотрит (#770,
 *  ADR-0038): это активность. В оболочке `shell-focus` — единственный
 *  достоверный сигнал возврата (WebView2 может сохранять `document.hasFocus`),
 *  без него видимое не дочитывалось бы до первого движения мыши. */
export function setShellVisible(visible: boolean): void {
  if (state.shellVisible === visible) return;
  commit({ shellVisible: visible }, visible);
}

/** Фокус/свёрнутость главного окна оболочки (событие shell-focus). */
export function setShellFocused(focused: boolean): void {
  if (state.shellFocused === focused) return;
  commit({ shellFocused: focused }, focused);
}

/**
 * Системная активность ПК от десктоп-оболочки (#1316): при `boolean` управляет
 * `presenceActive` независимо от видимости окна и НЕ трогает `lastInputAt`/чтение;
 * `null` возвращает браузерный/фолбэк-режим.
 */
export function setSystemActive(active: boolean | null): void {
  if (state.systemActive === active) return;
  commit({ systemActive: active }, false);
}

function noteInput(): void {
  commit({}, true);
}

let lastPointerMoveAt = 0;

function onPointerMove(): void {
  const now = Date.now();
  if (now - lastPointerMoveAt < POINTER_MOVE_THROTTLE_MS) return;
  lastPointerMoveAt = now;
  noteInput();
}

function onVisibilityChange(): void {
  commit({ visible: document.visibilityState !== 'hidden' });
}

function onFocus(): void {
  // Возврат фокуса = активность: «вернулся и смотрю» дочитывает видимое.
  commit({ focused: true }, true);
}

function onBlur(): void {
  commit({ focused: false });
}

let installed: (() => void) | null = null;

/**
 * Начать слежение за вводом/видимостью (идемпотентно; зовётся хостом
 * приложения при монтировании). Слушатели passive — ничего не отменяют.
 */
export function startAttentionTracking(): () => void {
  if (started || typeof document === 'undefined') return () => {};
  started = true;
  lastPointerMoveAt = 0;
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('focus', onFocus);
  window.addEventListener('blur', onBlur);
  const options: AddEventListenerOptions = { passive: true };
  const inputEvents = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;
  for (const type of inputEvents) window.addEventListener(type, noteInput, options);
  window.addEventListener('pointermove', onPointerMove, options);
  installed = () => {
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('focus', onFocus);
    window.removeEventListener('blur', onBlur);
    for (const type of inputEvents) window.removeEventListener(type, noteInput);
    window.removeEventListener('pointermove', onPointerMove);
  };
  // Хост (AppShell) снимает слежение при размонтировании; повторный start
  // после stop снова навешивает слушатели (#1032).
  return () => {
    if (!started) return;
    started = false;
    installed?.();
    installed = null;
  };
}

/**
 * Сброс состояния (только тесты): детерминированные входные флаги без
 * зависимости от quirks jsdom (hasFocus/visibilityState).
 */
export function resetAttentionForTests(overrides: Partial<AttentionSnapshot> = {}): void {
  if (installed !== null) {
    installed();
    installed = null;
  }
  started = false;
  if (expiryTimer !== null) {
    clearTimeout(expiryTimer);
    expiryTimer = null;
  }
  listeners.clear();
  lastPointerMoveAt = 0;
  state = {
    visible: true,
    focused: true,
    shellVisible: true,
    shellFocused: true,
    lastInputAt: Date.now(),
    systemActive: null,
    ...overrides,
  };
  lastNotified = attentionFlags();
  scheduleExpiry();
}
