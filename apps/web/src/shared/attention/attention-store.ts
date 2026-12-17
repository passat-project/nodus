import { isTouchOrMobile } from '../lib/use-mobile.js';

/**
 * Единый источник «внимание пользователя» (#770, #1516, #1624, ADR-0038): один ответ
 * на вопрос «человек действительно смотрит и взаимодействует?» для квитанций
 * прочтения, автоскролла, попапов и статуса присутствия.
 *
 * Три уровня:
 *  - `windowAttentive` = сессия не заблокирована (`!systemLocked`) + вкладка
 *    видима + окно и оболочка в фокусе (не свёрнута, не трей);
 *  - `userActive` = `windowAttentive` + ПК не в простое (`systemActive !== false`)
 *    + осмысленный ввод в окне (клик, колесо, клавиша, касание — БЕЗ движения
 *    мыши `pointermove`, БЕЗ кнопок управления окном и БЕЗ клавиш-модификаторов)
 *    за последние 30 с — единственное право ставить «прочитано»;
 *  - `presenceActive` = в оболочке (#1316) — системная активность всего ПК
 *    (`systemActive`, 5 мин простоя ОС / мгновенный away при `Win+L`);
 *    в браузере и старых оболочках (`systemActive === null`, #772) — приложение
 *    видимо + ввод за 5 мин.
 *
 * Пассивное получение фокуса окна (закрытие чужого окна поверх Nodus, клик по
 * крестику неактивного окна, возврат фокуса после попапа) НЕ считается вводом:
 * чтение запускается только после реального действия пользователя (#1516).
 */

/** Окно «пользователь действует»: осмысленный ввод не старше 30 с. */
export const USER_ACTIVE_WINDOW_MS = 30_000;
/** Окно присутствия («отошёл»): ввод не старше 5 мин (#772). */
export const PRESENCE_ACTIVE_WINDOW_MS = 5 * 60_000;

/** Элементы рамки безрамочного окна, клик по которым НЕ означает чтение чата (#1516). */
const SHELL_WINDOW_CONTROL_SELECTOR = '[data-shell-window-control], [data-shell-drag-zone]';

/** Одиночные модификаторы и служебные клавиши, не считающиеся чтением (#1516). */
const IGNORED_KEYS = new Set(
  'Alt AltGraph CapsLock Control Meta NumLock ScrollLock Shift'.split(' '),
);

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

export interface AttentionFlags {
  windowAttentive: boolean;
  userActive: boolean;
  presenceActive: boolean;
}

type Listener = () => void;

const listeners = new Set<Listener>();
/** Подписчики на уход главного окна десктоп-оболочки в трей (крестик [×], #1569). */
const shellHideListeners = new Set<Listener>();
let started = false;
let expiryTimer: ReturnType<typeof setTimeout> | null = null;
let lastNotified: AttentionFlags;
/** Флаг тестового сброса: в jsdom `document.hasFocus()` возвращает false, поэтому
 *  после `resetAttentionForTests()` автосинхронизация DOM отключена, если не
 *  передано явно `syncFromDom: true`. В продакшене всегда `false`. */
let testResetActive = false;
/** Потеря внимания (blur / сворачивание / трей) требует нового осмысленного
 *  ввода после возврата фокуса, чтобы пассивный `focus` не читал сообщения,
 *  пришедшие и подкрученные в фоне (#1516, #1569). */
let needsInputAfterBlur = false;

function initialSnapshot(): AttentionSnapshot {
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
    // На холодном старте / автозапуске / перезагрузке в трее ждём первого
    // реального действия пользователя — иначе окно в фоне читало бы 30 с (#1516).
    lastInputAt: 0,
    systemActive: null,
    systemLocked: false,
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
    !state.systemLocked &&
    state.visible &&
    state.focused &&
    state.shellVisible &&
    state.shellFocused;
  const activeFor = now - state.lastInputAt;
  const notSystemAway = state.systemActive !== false;
  return {
    windowAttentive,
    userActive:
      windowAttentive &&
      notSystemAway &&
      !needsInputAfterBlur &&
      state.lastInputAt > 0 &&
      activeFor <= USER_ACTIVE_WINDOW_MS,
    presenceActive:
      state.systemActive !== null
        ? state.systemActive
        : !state.systemLocked &&
          state.visible &&
          state.shellVisible &&
          state.lastInputAt > 0 &&
          activeFor <= PRESENCE_ACTIVE_WINDOW_MS,
  };
}

/** Окно на виду: сессия открыта, вкладка видима, фокус окна и оболочки, не трей. */
export function isWindowAttentive(now: number = Date.now()): boolean {
  return attentionFlags(now).windowAttentive;
}

/** Право ставить «прочитано»: окно на виду + не «Отошёл» + ввод за последние 30 с. */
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
 * Подписка на скрытие главного окна оболочки в трей (нажатие крестика `[×]`,
 * переход `shellVisible: true → false`, #1569). Не срабатывает на сворачивание
 * `[—]` или переключение фокуса (`Alt+Tab`). Используется для сброса открытого
 * чата и тредов по модели Telegram Desktop (`MainWindow::hideNoQuit`).
 */
export function subscribeShellHide(fn: Listener): () => void {
  shellHideListeners.add(fn);
  return () => shellHideListeners.delete(fn);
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
  if (state.lastInputAt <= 0 || state.systemLocked) return;
  const now = Date.now();
  const windowAttentive =
    state.visible && state.focused && state.shellVisible && state.shellFocused;
  const presenceVisible = state.systemActive === null && state.visible && state.shellVisible;
  let nextDelay: number | null = null;
  if (windowAttentive && !needsInputAfterBlur && state.systemActive !== false) {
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
  const wasAttentive =
    !state.systemLocked &&
    state.visible &&
    state.focused &&
    state.shellVisible &&
    state.shellFocused;
  state = {
    ...state,
    ...patch,
    ...(activity ? { lastInputAt: Date.now() } : {}),
  };
  const nowAttentive =
    !state.systemLocked &&
    state.visible &&
    state.focused &&
    state.shellVisible &&
    state.shellFocused;
  if (activity) {
    needsInputAfterBlur = false;
  } else if (wasAttentive && !nowAttentive) {
    needsInputAfterBlur = true;
  }
  refresh();
}

/** Видимость оболочки (скрытие/возврат из трея): сама по себе вводом не считается (#1516).
 *  Переход `true → false` (крестик `[×]`) уведомляет `subscribeShellHide` (#1569). */
export function setShellVisible(visible: boolean): void {
  if (state.shellVisible === visible) return;
  const hiding = state.shellVisible && !visible;
  commit({ shellVisible: visible }, false);
  if (hiding) {
    for (const fn of [...shellHideListeners]) fn();
  }
}

/** Фокус/свёрнутость главного окна оболочки (событие shell-focus): пассивная смена фокуса вводом не считается (#1516). */
export function setShellFocused(focused: boolean): void {
  if (state.shellFocused === focused) return;
  commit({ shellFocused: focused }, false);
}

/**
 * Системная активность ПК и блокировка экрана от десктоп-оболочки (#1316, #1516):
 * - `active: boolean` управляет `presenceActive` и при `false` (5 мин простоя)
 *   обнуляет `lastInputAt`, запрещая `userActive` до реального ввода в окне;
 * - `locked: true` (`Win+L` / отключение RDP) дополнительно гасит `windowAttentive`
 *   и сбрасывает `lastInputAt`, чтобы отключённая RDP-сессия не читала сообщения;
 * - `active: null` возвращает браузерный/фолбэк-режим.
 */
export function setSystemActive(active: boolean | null, locked = false): void {
  const nextLocked = active === null ? false : locked;
  if (state.systemActive === active && state.systemLocked === nextLocked) return;
  const resetInput = nextLocked || active === false;
  commit(
    {
      systemActive: active,
      systemLocked: nextLocked,
      ...(resetInput ? { lastInputAt: 0 } : {}),
    },
    false,
  );
}

/**
 * Явная фиксация осознанного действия пользователя из доверенного канала
 * (например, клик по десктопному попапу уведомления или deep link, #1516).
 */
export function markUserInteraction(): void {
  commit({}, true);
}

/**
 * Фиксация реального набора текста в композере чата (#1638): если вкладка
 * видима и сессия ОС не заблокирована, снимает устаревший 2-секундный простой
 * ПК (`systemActive === false`) и рассинхрон фокуса WebView2/оболочки — иначе
 * собеседник уже видит «печатает…», а квитанция «Просмотрено» заблокирована.
 */
export function markComposerInteraction(): void {
  if (state.systemLocked) return;
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
  const patch: Partial<AttentionSnapshot> = {
    visible: true,
    focused: true,
    shellVisible: true,
    shellFocused: true,
  };
  if (state.systemActive === false) patch.systemActive = true;
  commit(patch, true);
}

/** Проверяет, является ли DOM-событие осмысленным взаимодействием с контентом (#1516). */
function isMeaningfulInput(event?: Event): boolean {
  if (!event) return true;
  // Клики по кнопкам рамки окна (свернуть, развернуть, закрыть на крестик) и
  // drag-зоне управляют окном, а не читают чат.
  if (
    (event.type === 'pointerdown' || event.type === 'touchstart') &&
    event.target instanceof Element &&
    event.target.closest(SHELL_WINDOW_CONTROL_SELECTOR) !== null
  ) {
    return false;
  }
  // Одиночные модификаторы и системные комбинации (`Alt+Tab`, `Win+L`, `Win+D`,
  // `Alt+F4`) не должны пробуждать чтение чата в момент ухода из окна.
  if (event.type === 'keydown' && 'key' in event) {
    const keyEvent = event as KeyboardEvent;
    if (IGNORED_KEYS.has(keyEvent.key) || keyEvent.altKey || keyEvent.metaKey) {
      return false;
    }
  }
  return true;
}

function noteInput(event?: Event): void {
  if (!isMeaningfulInput(event)) return;
  // Реальный осмысленный ввод внутри открытого незаблокированного окна сразу
  // снимает устаревший флаг простоя ПК (`systemActive === false`, 2-сек поллер
  // Tauri), не дожидаясь следующего тика поллера (#1638).
  const patch: Partial<AttentionSnapshot> =
    !state.systemLocked && state.systemActive === false ? { systemActive: true } : {};
  commit(patch, true);
}

function onVisibilityChange(): void {
  const visible = document.visibilityState !== 'hidden';
  // На мобильных touch-устройствах/PWA возврат из фона или открытие по тапу
  // на Web Push само является осознанным действием (#1624): на ПК (в т.ч. в
  // Tauri, где `isTouchOrMobile()` всегда false) строгие правила #1516 сохраняются.
  const mobileWake = visible && isTouchOrMobile();
  commit(mobileWake ? { visible: true, focused: true } : { visible }, mobileWake);
}

function onFocus(): void {
  // На десктопе пассивное получение фокуса (закрытие чужого окна поверх Nodus
  // или клик по крестику неактивного окна) не считается активностью чтения (#1516).
  // На мобильном PWA фокус после тапа по пушу засчитывается как активность (#1624).
  const mobileWake = isTouchOrMobile() && document.visibilityState !== 'hidden';
  commit({ focused: true }, mobileWake);
}

function onBlur(): void {
  commit({ focused: false });
}

let installed: (() => void) | null = null;

/**
 * Начать слежение за вводом/видимостью (идемпотентно; зовётся хостом
 * приложения при монтировании). Синхронизирует `visible`/`focused` с текущим
 * DOM на случай смены фокуса до монтирования или перелогина (#1516).
 */
export function startAttentionTracking(options?: { syncFromDom?: boolean }): () => void {
  if (started || typeof document === 'undefined') return () => {};
  started = true;
  // Подхватываем фактическое состояние вкладки/фокуса, которое могло измениться
  // между импортом бандла и монтированием AppShell (или при перелогине, #1516).
  const shouldSync = options?.syncFromDom ?? !testResetActive;
  if (shouldSync) {
    const visible = document.visibilityState !== 'hidden';
    const focused = document.hasFocus();
    // На мобильном холодный старт PWA по тапу на пуш сразу открывает видимый
    // экран чата без дополнительного касания внутри страницы (#1624).
    const mobileWake = visible && focused && isTouchOrMobile();
    commit({ visible, focused }, mobileWake);
  }
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('focus', onFocus);
  window.addEventListener('blur', onBlur);
  // Capture-фаза (#1516): компоненты, гасящие всплытие `pointerdown` (`TabsStrip`,
  // `EdgeScrollbar`), всё равно фиксируются как намеренное действие пользователя,
  // а `[data-shell-window-control]` и пустая `[data-shell-drag-zone]` отсекаются
  // в `isMeaningfulInput`.
  const listenerOptions: AddEventListenerOptions = { passive: true, capture: true };
  // Только осмысленный ввод: клик, клавиша, прокрутка колёсиком, касание (#1516).
  // `pointermove` намеренно исключён (как в `apps/desktop/src-tauri/src/activity.rs`):
  // случайный пронос курсора, вибрация мыши и синтетический pointermove WebView2
  // при сдвиге вёрстки не должны будить чтение сообщений.
  const inputEvents = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;
  for (const type of inputEvents) window.addEventListener(type, noteInput, listenerOptions);
  installed = () => {
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('focus', onFocus);
    window.removeEventListener('blur', onBlur);
    for (const type of inputEvents) window.removeEventListener(type, noteInput, { capture: true });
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
  shellHideListeners.clear();
  testResetActive = true;
  needsInputAfterBlur = false;
  state = {
    visible: true,
    focused: true,
    shellVisible: true,
    shellFocused: true,
    lastInputAt: Date.now(),
    systemActive: null,
    systemLocked: false,
    ...overrides,
  };
  lastNotified = attentionFlags();
  scheduleExpiry();
}
