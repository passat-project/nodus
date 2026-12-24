import { registerSessionReset } from '../session-reset.js';
import {
  bindScrollOwner,
  clearFeedPinSuppression,
  releaseScrollOwner,
  suppressFeedPinBottom,
} from './scroll-owner.js';

/**
 * Плавная анимация появления новых сообщений внизу ленты чата (#1525, модель
 * Telegram Web K/A):
 *
 * 1. Реестр свежих сообщений (`markOutgoingMessage` / `markIncomingMessage` /
 *    `getMessageEnterKind`): отличает только что отправленные и свежеполученные
 *    сообщения от истории при открытии чата или перемонтировании окна виртуализатора.
 *    Индексируется по `stableMessageKey` (`authorId:clientMessageId`), поэтому при
 *    подтверждении отправки от сервера (`tempId → serverId`) анимация НЕ сбрасывается.
 * 2. Единый 60-fps контроллер подъёма ленты (`animateFeedAppend`):
 *    - в длинной ленте (есть вертикальный скролл) плавно ведёт `scrollTop` по
 *      кривой `RiseProgress` из Telegram Desktop (`cubic-bezier(0.25, 0.1, 0.25, 1)`),
 *      подавляя мгновенный телепорт `pinBottom` в `useFeedWindow`;
 *    - в короткой ленте (где сообщения прижаты вниз через `justify-end` и скролла нет)
 *      делает FLIP-подъём `MessageGroup` через GPU `translateY(deltaH → 0)`,
 *      освобождая композитный слой по завершении;
 *    - на границе переполнения бесшовно делит подъём между `scrollTop` и FLIP;
 *    - при быстрой очереди (burst) ускоряется и плавно подхватывает текущую позицию;
 *    - при любом жесте читателя (колесо, тач, скроллбар, клавиши) немедленно уступает.
 */

/** Характер анимации входа конкретного сообщения. */
export type FeedEnterKind = 'send' | 'send-burst' | 'incoming';

/** CSS-класс анимации входа пузыря и синхронной аватарки новой серии (#1525). */
export function feedEnterAnimationClass(kind: FeedEnterKind | null): string | null {
  if (!kind) return null;
  if (kind === 'incoming') return 'chat-msg-recv-in';
  return kind === 'send-burst' ? 'chat-msg-send-in-burst' : 'chat-msg-send-in';
}

/** Длительность плавного подъёма ленты (мс): одиночная отправка, входящее, burst. */
export const FEED_SEND_DURATION_MS = 340;
export const FEED_INCOMING_DURATION_MS = 320;
export const FEED_BURST_DURATION_MS = 220;

/** Порог между двумя своими отправками, ниже которого включается быстрый burst-режим (мс). */
const BURST_WINDOW_MS = 700;
/** Время жизни пометки свежего сообщения в реестре (мс): хватает на всю анимацию и подтверждение сервера. */
const ENTER_TTL_MS = 1400;
/** Хвост подавления `pinBottom` после конца подъёма (мс): перекрывает задержку и доезд пузыря. */
const PIN_SUPPRESS_TAIL_MS = 220;

interface EnterEntry {
  kind: FeedEnterKind;
  expiresAt: number;
}

/** Реестр свежепоявившихся сообщений по их стабильному ключу. */
const enterRegistry = new Map<string, EnterEntry>();
/** Момент последней своей отправки по scope (для детектора burst). */
const lastOutgoingByScope = new Map<string, number>();

/** Активные анимации подъёма по вьюпорту (для `isFeedAppendAnimating` и подхвата при burst). */
interface ActiveAppend {
  currentFlipY: number;
  cancel: () => void;
}
const activeAppends = new WeakMap<HTMLElement, ActiveAppend>();
/** Подписчики на завершение/прерывание анимации подъёма вьюпорта (`completed`: true — штатно, false — прервано жестом, #1638, #1844). */
const appendEndListeners = new WeakMap<HTMLElement, Set<(completed: boolean) => void>>();

/** Подписывается на завершение FLIP/scroll-подъёма ленты для заданного вьюпорта (#1638, #1844). */
export function subscribeFeedAppendEnd(
  viewport: HTMLElement,
  listener: (completed: boolean) => void,
): () => void {
  let set = appendEndListeners.get(viewport);
  if (!set) {
    set = new Set();
    appendEndListeners.set(viewport, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) appendEndListeners.delete(viewport);
  };
}

/** Уведомляет подписчиков вьюпорта, что трансформация `translateY` снята и геометрия осела (#1638, #1844). */
function notifyFeedAppendEnd(viewport: HTMLElement, completed: boolean): void {
  const set = appendEndListeners.get(viewport);
  if (!set) return;
  for (const listener of [...set]) listener(completed);
}

/** Удаляет просроченные записи из реестров, чтобы карты не росли без границ. */
function pruneExpired(now: number): void {
  for (const [key, entry] of enterRegistry) {
    if (entry.expiresAt <= now) enterRegistry.delete(key);
  }
  for (const [scope, ts] of lastOutgoingByScope) {
    if (now - ts >= BURST_WINDOW_MS) lastOutgoingByScope.delete(scope);
  }
}

/** Помечает только что отправленное своё сообщение для плавного всплытия из композера. */
export function markOutgoingMessage(scope: string, stableKey: string): FeedEnterKind {
  const now = performance.now();
  pruneExpired(now);
  const prev = lastOutgoingByScope.get(scope) ?? 0;
  const kind: FeedEnterKind = now - prev < BURST_WINDOW_MS ? 'send-burst' : 'send';
  lastOutgoingByScope.set(scope, now);
  enterRegistry.set(stableKey, { kind, expiresAt: now + ENTER_TTL_MS });
  return kind;
}

/** Помечает свежепришедшее по WS входящее сообщение для мягкого выезда снизу. */
export function markIncomingMessage(stableKey: string): void {
  const now = performance.now();
  pruneExpired(now);
  // Не перебиваем уже выставленную пометку своей отправки.
  const existing = enterRegistry.get(stableKey);
  if (existing && existing.expiresAt > now) return;
  enterRegistry.set(stableKey, { kind: 'incoming', expiresAt: now + ENTER_TTL_MS });
}

/** Возвращает активный тип анимации входа для стабильного ключа сообщения или `null`. */
export function getMessageEnterKind(stableKey: string | undefined): FeedEnterKind | null {
  if (!stableKey) return null;
  const entry = enterRegistry.get(stableKey);
  if (!entry) return null;
  if (entry.expiresAt <= performance.now()) {
    enterRegistry.delete(stableKey);
    return null;
  }
  return entry.kind;
}

/** Идёт ли сейчас на вьюпорте плавная анимация подъёма нового сообщения у дна. */
export function isFeedAppendAnimating(viewport: HTMLElement): boolean {
  return activeAppends.has(viewport);
}

/** Сбрасывает модульный реестр анимаций (при смене сессии и для изоляции unit-тестов). */
export function resetFeedEnterRegistry(): void {
  enterRegistry.clear();
  lastOutgoingByScope.clear();
}

registerSessionReset(resetFeedEnterRegistry);

/** Метрики геометрии до и после вставки нового сообщения в хвост ленты. */
export interface FeedAppendMetrics {
  /** Максимальный скролл до вставки (`scrollHeight - clientHeight`). */
  prevMaxScroll: number;
  /** Высота вьюпорта до вставки (для учёта сжатия многострочного композера). */
  prevClientHeight: number;
  /** Текущая высота вьюпорта после вставки. */
  clientHeight: number;
  /** Текущий `scrollHeight` после вставки. */
  scrollHeight: number;
  /** Текущий `scrollTop` после вставки (до старта анимации). */
  scrollTop: number;
  /** Прирост высоты `MessageGroup` в px (учитывает новый пузырь, отступы, `DayChip`). */
  addedHeight: number;
  /** Недоигранный FLIP-остаток (px) от прерванной предыдущей анимации при burst. */
  carryFlipY?: number;
  /** Характер появления сообщения. */
  kind: FeedEnterKind;
}

/** План единого 60-fps подъёма ленты на высоту нового сообщения. */
export interface FeedAppendPlan {
  startScrollTop: number;
  scrollDelta: number;
  flipDelta: number;
  durationMs: number;
}

/**
 * Чистая математика расчёта подъёма ленты для длинной, короткой и пограничной ленты (#1525):
 * - в длинной ленте (`prevMaxScroll > 1`): всё движение несёт `scrollTop`, `flipDelta = 0`
 *   (родитель без `transform` — `position: sticky` аватаров и дат не затрагивается);
 * - в короткой ленте (`prevMaxScroll <= 1`): сообщения прижаты к низу через `justify-end`,
 *   поэтому визуальный сдвиг вверх (`addedHeight - compShrink`) делится между новым скроллом
 *   (`scrollDelta`) и GPU FLIP `translateY` (`flipDelta`).
 */
export function computeFeedAppendPlan(metrics: FeedAppendMetrics): FeedAppendPlan | null {
  const liveMax = Math.max(0, metrics.scrollHeight - metrics.clientHeight);
  const compShrink = Math.max(0, metrics.clientHeight - metrics.prevClientHeight);
  const startScrollTop = Math.min(metrics.scrollTop, liveMax);
  const scrollDelta = Math.max(0, liveMax - startScrollTop);
  const carry = Math.max(0, metrics.carryFlipY ?? 0);
  const rawFlip =
    metrics.prevMaxScroll <= 1 ? Math.max(0, metrics.addedHeight - compShrink - scrollDelta) : 0;
  const flipDelta = rawFlip + carry;

  if (scrollDelta <= 0.5 && flipDelta <= 0.5) return null;

  const durationMs =
    metrics.kind === 'send-burst'
      ? FEED_BURST_DURATION_MS
      : metrics.kind === 'incoming'
        ? FEED_INCOMING_DURATION_MS
        : FEED_SEND_DURATION_MS;

  return { startScrollTop, scrollDelta, flipDelta, durationMs };
}

/**
 * Вычисляет кривую `cubic-bezier(0.25, 0.1, 0.25, 1)` — точную функцию подъёма ленты
 * `RiseProgress` из Telegram Desktop (`message_sending_text_flight.cpp`): мягкий старт
 * без рывка и длинное бархатное торможение к финальной позиции.
 */
function cubicBezierTelegramRise(x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  // Решаем B_x(t) = x методом Ньютона (p1x=0.25, p2x=0.25 → cx=0.75, bx=-0.75, ax=1).
  let t = x;
  for (let i = 0; i < 6; i += 1) {
    const bx = ((t - 0.75) * t + 0.75) * t - x;
    const dx = (3 * t - 1.5) * t + 0.75;
    t = Math.max(0, Math.min(1, t - bx / dx));
  }
  // B_y(t) для p1y=0.1, p2y=1.0 → cy=0.3, by=2.4, ay=-1.7.
  return ((-1.7 * t + 2.4) * t + 0.3) * t;
}

/**
 * Запускает единый 60-fps подъём ленты (скролл + FLIP для короткой ленты) и
 * становится единственным хозяином `scrollTop` на время анимации.
 */
export function animateFeedAppend({
  viewport,
  group,
  metrics,
  onDone,
}: {
  viewport: HTMLElement;
  group: HTMLElement | null;
  metrics: Omit<FeedAppendMetrics, 'carryFlipY'>;
  onDone?: () => void;
}): () => void {
  const prevActive = activeAppends.get(viewport);
  const carryFlipY = prevActive?.currentFlipY ?? 0;
  // Останавливаем прежнюю анимацию/доводку, сохраняя текущий недоигранный сдвиг.
  if (prevActive) prevActive.cancel();
  else releaseScrollOwner(viewport);

  const plan = computeFeedAppendPlan({ ...metrics, carryFlipY });
  if (!plan) {
    if (group && carryFlipY > 0) group.style.transform = '';
    delete viewport.dataset.feedFlip;
    delete viewport.dataset.feedAppending;
    viewport.style.removeProperty('--feed-append-avatar-bottom');
    return () => undefined;
  }

  suppressFeedPinBottom(viewport, plan.durationMs + PIN_SUPPRESS_TAIL_MS);

  // Точная нижняя линия последнего пузыря (высота ViewsLine + отступы контента):
  // удерживает sticky-аватар продолжающейся серии ровно на месте при подъёме
  // вместо провала на `bottom: 8px` с последующим рывком вверх (#1525).
  // Разность `group.bottom - tailSeries.bottom` инвариантна к `carryFlipY`.
  const content = viewport.firstElementChild;
  const seriesNodes = viewport.querySelectorAll<HTMLElement>('[data-slot="message-run-group"]');
  const tailSeries = seriesNodes[seriesNodes.length - 1];
  const contentPadBottom = content
    ? Number.parseFloat(window.getComputedStyle(content).paddingBottom) || 0
    : 0;
  const tailGap =
    group && tailSeries
      ? group.getBoundingClientRect().bottom - tailSeries.getBoundingClientRect().bottom
      : 0;
  const avatarBottomPx = Math.max(8, Math.round(tailGap + contentPadBottom));
  viewport.style.setProperty('--feed-append-avatar-bottom', `${avatarBottomPx}px`);

  // Флаги состояния на вьюпорте (#1525):
  // - `data-feed-appending`: прячет стрелку «вниз» и синхронизирует аватар на время подъёма;
  // - `data-feed-flip`: скрывает ложный скроллбар при FLIP-подъёме короткой ленты.
  const isPureFlip = plan.scrollDelta <= 0.5 && plan.flipDelta > 0.5;
  viewport.dataset.feedAppending = 'true';
  if (isPureFlip) viewport.dataset.feedFlip = 'true';
  else delete viewport.dataset.feedFlip;

  // Кадр 0 (до Paint, синхронно в useLayoutEffect): ставим FLIP-компенсацию,
  // чтобы в первом отрисованном кадре старые сообщения стояли на прежней точке.
  const applyFlip = (y: number): void => {
    if (!group) return;
    group.style.transform = y > 0.25 ? `translateY(${y.toFixed(2)}px)` : '';
  };
  applyFlip(plan.flipDelta);

  let frame = 0;
  let stopped = false;
  // Замер старта — момент запуска в `useLayoutEffect`: первый rAF сразу делает
  // первый мягкий шаг, без 2-кадровой паузы, когда пузырь уже начал выезжать.
  const launchedAt = performance.now();
  let startedAt: number | null = null;
  // Живая стартовая позиция скролла читается на первом rAF — уже ПОСЛЕ того,
  // как `useFeedWindow.sync()` выставит точные распорки и применит сдвиг якоря.
  let liveStartScrollTop: number | null = null;
  let unbind: () => void = () => undefined;

  /** Снимает CSS-флаги анимации с вьюпорта, если новую анимацию не запустили поверх. */
  const clearViewportFlags = (deferAppending: boolean): void => {
    if (activeAppends.has(viewport)) return;
    delete viewport.dataset.feedFlip;
    if (!deferAppending) {
      delete viewport.dataset.feedAppending;
      viewport.style.removeProperty('--feed-append-avatar-bottom');
      return;
    }
    // После штатной посадки на дно даём один кадр нативное `scroll`-событие
    // примитиву `MessageScroller`, чтобы он перевёл кнопку в `data-active="false"`.
    window.requestAnimationFrame(() => {
      if (!activeAppends.has(viewport)) {
        delete viewport.dataset.feedAppending;
        viewport.style.removeProperty('--feed-append-avatar-bottom');
      }
    });
  };

  const state: ActiveAppend = {
    currentFlipY: plan.flipDelta,
    cancel: () => {
      if (stopped) return;
      stopped = true;
      if (frame !== 0) window.cancelAnimationFrame(frame);
      frame = 0;
      if (activeAppends.get(viewport) === state) activeAppends.delete(viewport);
      unbind();
    },
  };
  activeAppends.set(viewport, state);

  const interrupt = (): void => {
    // Идемпотентность контракта `bindScrollOwner`: повторный вызов при cleanup не должен
    // повторно дёргать `clearFeedPinSuppression` и `notifyFeedAppendEnd` (#1844).
    if (stopped) return;
    state.cancel();
    applyFlip(0);
    state.currentFlipY = 0;
    clearViewportFlags(false);
    clearFeedPinSuppression(viewport);
    notifyFeedAppendEnd(viewport, false);
  };
  unbind = bindScrollOwner(viewport, interrupt, true);

  const step = (now: number): void => {
    if (stopped) return;
    if (startedAt === null) {
      // Если первый rAF пришёл в разумном окне от запуска, учитываем прошедшие мс
      // (без перескока при длинном лаге > 32мс); в тестовых моках с синтетическим `now`
      // отсчитываем от самого `now`.
      const gap = now - launchedAt;
      startedAt = gap >= 0 && gap <= 32 ? launchedAt : now;
      liveStartScrollTop = viewport.scrollTop;
    }
    const progress = Math.max(0, Math.min(1, (now - startedAt) / plan.durationMs));
    const eased = cubicBezierTelegramRise(progress);

    const liveMax = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    const baseScrollTop = Math.min(liveStartScrollTop ?? plan.startScrollTop, liveMax);
    if (plan.scrollDelta > 0.5) {
      viewport.scrollTop = baseScrollTop + (liveMax - baseScrollTop) * eased;
    }
    const nextFlip = plan.flipDelta * (1 - eased);
    state.currentFlipY = nextFlip;
    applyFlip(nextFlip);

    if (progress < 1) {
      frame = window.requestAnimationFrame(step);
      return;
    }

    // Финальная посадка и освобождение композитного слоя (без лишнего рывка, если уже на дне).
    state.cancel();
    applyFlip(0);
    state.currentFlipY = 0;
    if (plan.scrollDelta > 0.5) {
      const endMax = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
      if (Math.abs(endMax - viewport.scrollTop) > 0.5) {
        viewport.scrollTop = endMax;
      }
    }
    clearViewportFlags(true);
    clearFeedPinSuppression(viewport);
    notifyFeedAppendEnd(viewport, true);
    onDone?.();
  };

  frame = window.requestAnimationFrame(step);
  return interrupt;
}
