import { isTouchOrMobile } from '../lib/use-mobile.js';
import {
  computeAttentionFlags,
  computeNextExpiryDelay,
  createInitialAttentionSnapshot,
  createPointerMoveFilter,
  isMeaningfulInput,
  matchesPushOpenTarget,
  type AttentionFlags,
  type AttentionSnapshot,
  type PushOpenTarget,
} from './attention-input.js';

export type { AttentionFlags, AttentionSnapshot, PushOpenTarget };

/**
 * Единый источник «внимание пользователя» (#770, #1516, #1624, #1844, ADR-0038): один ответ
 * на вопрос «человек действительно смотрит и взаимодействует?» для квитанций
 * прочтения, автоскролла, попапов и статуса присутствия.
 *
 * Три уровня:
 *  - `windowAttentive` = сессия не заблокирована (`!systemLocked`) + вкладка
 *    видима + окно и оболочка в фокусе (не свёрнута, не трей);
 *  - `userActive` = `windowAttentive` + ПК не в простое (`systemActive !== false`)
 *    + осмысленный ввод в окне (клик, колесо, клавиша, касание или осознанное
 *    движение мыши ≥ 24 px в активном окне, модель Telegram Desktop) за последние
 *    60 с — единственное право ставить «прочитано»;
 *  - `presenceActive` = в оболочке (#1316) — системная активность всего ПК
 *    (`systemActive`, 5 мин простоя ОС / мгновенный away при `Win+L`);
 *    в браузере и старых оболочках (`systemActive === null`, #772) — приложение
 *    видимо + ввод за 5 мин.
 */

/** Окно «пользователь действует»: ввод не старше 60 с (модель Telegram Desktop, #1844). */
export const USER_ACTIVE_WINDOW_MS = 60_000;
/** Окно присутствия («отошёл»): ввод не старше 5 мин (#772). */
export const PRESENCE_ACTIVE_WINDOW_MS = 5 * 60_000;
/** Окно защиты фокуса после клика по пуш-уведомлению (мс): закрытие попапа не сбрасывает внимание. */
const PUSH_FOCUS_GRACE_MS = 1_200;
/** Окно мгновенного автопрочтения видимых сообщений после клика по пушу (мс). */
const PUSH_IMMEDIATE_READ_MS = 4_000;

type Listener = () => void;

const listeners = new Set<Listener>();
/** Подписчики на уход главного окна десктоп-оболочки в трей (крестик [×], #1569). */
const shellHideListeners = new Set<Listener>();
let started = false;
let expiryTimer: ReturnType<typeof setTimeout> | null = null;
let lastNotified: AttentionFlags;
let testResetActive = false;
let needsInputAfterBlur = false;
/** Фильтр живого движения мыши в активном окне (#1844). */
const pointerMoveFilter = createPointerMoveFilter();
/** Время до окончания защиты фокуса при переходе по пуш-уведомлению (мс). */
let pushFocusGraceUntil = 0;
/** Время до окончания режима мгновенного прочтения после клика по пушу (мс). */
let pushImmediateReadUntil = 0;
/** Целевая беседа/тред перехода по десктоп-попапу (`null` = Web Push с уже целевым URL, #1844). */
let pushImmediateTarget: PushOpenTarget | null = null;

let state: AttentionSnapshot = createInitialAttentionSnapshot();

/** Текущий снимок внимания (без производных флагов). */
export function getAttention(): AttentionSnapshot {
  return state;
}

/** Производные флаги на момент `now` (Date.now по умолчанию). */
export function attentionFlags(now: number = Date.now()): AttentionFlags {
  return computeAttentionFlags(
    state,
    needsInputAfterBlur,
    now,
    USER_ACTIVE_WINDOW_MS,
    PRESENCE_ACTIVE_WINDOW_MS,
  );
}

/** Окно на виду: сессия открыта, вкладка видима, фокус окна и оболочки, не трей. */
export function isWindowAttentive(now: number = Date.now()): boolean {
  return attentionFlags(now).windowAttentive;
}

/** Право ставить «прочитано»: окно на виду + не «Отошёл» + ввод за последние 60 с. */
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
 * 60 с (`userActive`) — при `windowAttentive`; 5 мин (`presenceActive`, #772) —
 * при видимом приложении (`visible && shellVisible`, фокус не требуется).
 */
function scheduleExpiry(): void {
  if (expiryTimer !== null) {
    clearTimeout(expiryTimer);
    expiryTimer = null;
  }
  const nextDelay = computeNextExpiryDelay(
    state,
    needsInputAfterBlur,
    Date.now(),
    USER_ACTIVE_WINDOW_MS,
    PRESENCE_ACTIVE_WINDOW_MS,
  );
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
    // Потеря внимания всегда требует нового ввода (защита от Alt+Tab и пассивного возврата фокуса, ADR-0038).
    needsInputAfterBlur = true;
  } else if (!wasAttentive && nowAttentive && Date.now() < pushFocusGraceUntil) {
    // Кратковременный blur от закрытия окна попапа с мгновенным возвратом фокуса в grace-окне (#1844).
    needsInputAfterBlur = false;
  }
  if (!nowAttentive) {
    pointerMoveFilter.reset();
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

/** Патч снятия рассинхрона фокуса WebView2 и устаревшего `systemActive === false` при видимом окне. */
function visibleWakePatch(): Partial<AttentionSnapshot> {
  const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
  const patch: Partial<AttentionSnapshot> = hidden
    ? {}
    : { visible: true, focused: true, shellVisible: true, shellFocused: true };
  if (state.systemActive === false) patch.systemActive = true;
  return patch;
}

/**
 * Явная фиксация осознанного действия пользователя из доверенного канала
 * (клик по попапу письма/задачи/проекта или deep link, #1516, #1844):
 * - при `wakeShell: true` (клик по десктоп-попапу, когда оболочка уже подняла окно)
 *   снимает рассинхрон фокуса WebView2 и `systemActive === false`;
 * - по умолчанию (deep link `open-url`) не перебивает `shellVisible: false` (трей).
 */
export function markUserInteraction(options?: { wakeShell?: boolean }): void {
  if (state.systemLocked) return;
  pushFocusGraceUntil = Date.now() + PUSH_FOCUS_GRACE_MS;
  const patch: Partial<AttentionSnapshot> = options?.wakeShell
    ? visibleWakePatch()
    : state.systemActive === false
      ? { systemActive: true }
      : {};
  commit(patch, true);
}

/**
 * Осознанный переход по клику на пуш-уведомление (десктоп-попап или Web Push, #1837, #1844):
 * снимает рассинхрон фокуса WebView2 и `systemActive === false`, защищает от краткого `blur`
 * при закрытии попапа и включает немедленное автопрочтение строго для `target` (если задан).
 */
export function markPushOpenInteraction(target: PushOpenTarget | null = null): void {
  if (state.systemLocked) return;
  const now = Date.now();
  pushFocusGraceUntil = now + PUSH_FOCUS_GRACE_MS;
  pushImmediateReadUntil = now + PUSH_IMMEDIATE_READ_MS;
  pushImmediateTarget = target;
  commit(visibleWakePatch(), true);
}

/** Истина в первые секунды после перехода по пушу для целевой беседы/треда (#1844). */
export function isPushImmediateReadActive(
  target?: PushOpenTarget,
  now: number = Date.now(),
): boolean {
  if (now >= pushImmediateReadUntil) return false;
  return (
    !target ||
    matchesPushOpenTarget(pushImmediateTarget, target.conversationId, target.threadRootId ?? null)
  );
}

/** Истина, пока активен переход по десктоп-попапу в ДРУГУЮ беседу/тред — блокирует фантомное чтение прежней (#1844). */
export function isPushTargetMismatch(
  conversationId: string,
  threadRootId: string | null = null,
  now: number = Date.now(),
): boolean {
  if (now >= pushImmediateReadUntil || pushImmediateTarget === null) return false;
  return !matchesPushOpenTarget(pushImmediateTarget, conversationId, threadRootId);
}

/**
 * Фиксация реального набора текста в композере чата (#1638): если вкладка
 * видима и сессия ОС не заблокирована, снимает устаревший 2-секундный простой
 * ПК (`systemActive === false`) и рассинхрон фокуса WebView2/оболочки.
 */
export function markComposerInteraction(): void {
  if (state.systemLocked) return;
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
  pushImmediateTarget = null;
  commit(visibleWakePatch(), true);
}

function noteInput(event?: Event): void {
  if (!isMeaningfulInput(event)) return;
  pushImmediateTarget = null;
  // Реальный осмысленный ввод внутри открытого незаблокированного окна сразу
  // снимает устаревший флаг простоя ПК (`systemActive === false`, 2-сек поллер
  // Tauri), не дожидаясь следующего тика поллера (#1638).
  const patch: Partial<AttentionSnapshot> =
    !state.systemLocked && state.systemActive === false ? { systemActive: true } : {};
  commit(patch, true);
}

/** Осознанное движение мыши внутри активного окна продлевает активность чтения (#1844). */
function onPointerMove(event: Event): void {
  if (!isWindowAttentive()) return;
  if (pointerMoveFilter.accept(event)) {
    noteInput();
  }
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
    // экран чата (#1624); на десктопе — только при одноразовом маркере клика по пушу (#1837).
    const pushWake = visible && isPushImmediateReadActive();
    const mobileWake = visible && focused && isTouchOrMobile();
    commit(
      pushWake ? { visible: true, focused: true } : { visible, focused },
      mobileWake || pushWake,
    );
  }
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('focus', onFocus);
  window.addEventListener('blur', onBlur);
  const listenerOptions: AddEventListenerOptions = { passive: true, capture: true };
  const inputEvents = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;
  for (const type of inputEvents) window.addEventListener(type, noteInput, listenerOptions);
  window.addEventListener('pointermove', onPointerMove, listenerOptions);
  installed = () => {
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('focus', onFocus);
    window.removeEventListener('blur', onBlur);
    for (const type of inputEvents) window.removeEventListener(type, noteInput, { capture: true });
    window.removeEventListener('pointermove', onPointerMove, { capture: true });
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
  pointerMoveFilter.reset();
  pushFocusGraceUntil = 0;
  pushImmediateReadUntil = 0;
  pushImmediateTarget = null;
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
