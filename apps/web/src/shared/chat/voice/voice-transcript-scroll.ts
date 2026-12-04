import { bindScrollOwner, releaseScrollOwner, suppressFeedPinBottom } from '../scroll-owner.js';

/** Отступ от края вьюпорта ленты при докрутке раскрытого голосового (px). */
export const TRANSCRIPT_VIEWPORT_PADDING_PX = 16;

/** Порог близости к дну ленты: если после докрутки до дна остаётся меньше
 *  этого значения — докручиваем ровно до самого дна без визуального зазора. */
const SNAP_TO_BOTTOM_EPSILON_PX = 56;

/**
 * Порог «прижат к низу» примитива `MessageScroller` (8 px): если анимация
 * закончится ближе к дну, библиотека позже сама дотянет ленту рывком. Поэтому
 * такой остаток мы плавно «съедаем» в той же анимации.
 */
export const FEED_BOTTOM_STICK_PX = 8;

/** Хвост удержания после последнего кадра (мс): поглощает запоздалые
 *  `requestAnimationFrame`-доводки библиотеки от последнего изменения размера. */
const HOLD_TAIL_MS = 140;

/** Параметры расчёта плавного скролла ленты ДО старта анимации раскрытия. */
export interface TranscriptExpandMetrics {
  /** Верхняя координата пузыря до раскрытия. */
  bubbleTop: number;
  /** Нижняя координата пузыря ПОСЛЕ раскрытия (`currentBottom + deltaH`). */
  projectedBottom: number;
  /** Верхняя координата вьюпорта ленты. */
  viewportTop: number;
  /** Нижняя координата вьюпорта ленты. */
  viewportBottom: number;
  /** Текущий `scrollTop` вьюпорта до старта анимации. */
  scrollTop: number;
  /** Прогнозируемый `maxScrollTop` после роста пузыря (`scrollHeight + deltaH - clientHeight`). */
  projectedMaxScrollTop: number;
  /** Отступ от краёв вьюпорта (по умолчанию 16 px). */
  padding?: number;
}

/** План синхронного скролла во время плавной анимации раскрытия. */
export interface TranscriptScrollPlan {
  startScrollTop: number;
  endScrollTop: number;
  /** Исходный зазор до дна ленты до старта анимации (`maxBefore - startScrollTop`). */
  initialBottomGap: number;
  /** Держать низ ленты на каждом кадре (раскрытие последнего сообщения). */
  snapToBottom: boolean;
  /** Лента уже у самого дна: низ прижимается точным дробным максимумом браузера. */
  pinBottom: boolean;
}

/**
 * Вычисляет целевой `scrollTop` ленты при плавном раскрытии транскрибации вниз (#1241):
 * - если прогнозируемый низ пузыря помещается внутри вьюпорта — возвращает `null`
 *   (скролл не меняется, пузырь раскрывается строго вниз, кнопка `^` стоит под курсором);
 * - если низ пузыря выходит за нижнюю границу ленты — возвращает целевой `scrollTop`,
 *   до которого лента плавно доедет синхронно с ростом высоты, не уводя верх пузыря
 *   за верхнюю границу экрана.
 */
export function computeTranscriptTargetScrollTop(
  metrics: TranscriptExpandMetrics,
): { target: number; snapToBottom: boolean } | null {
  const padding = metrics.padding ?? TRANSCRIPT_VIEWPORT_PADDING_PX;
  const overflowBottom = metrics.projectedBottom + padding - metrics.viewportBottom;
  if (overflowBottom <= 0.5) return null;

  const maxDownShift = Math.max(0, metrics.bubbleTop - (metrics.viewportTop + padding));
  const shift = Math.min(overflowBottom, maxDownShift);
  if (shift <= 0.5) return null;

  const target = Math.min(metrics.projectedMaxScrollTop, metrics.scrollTop + shift);
  const fullBottomShift = metrics.projectedMaxScrollTop - metrics.scrollTop;
  const remain = metrics.projectedMaxScrollTop - target;
  // Остаток ≤ 8 px библиотека всё равно дотянула бы рывком — забираем его в анимацию.
  if (
    remain <= FEED_BOTTOM_STICK_PX ||
    (remain <= SNAP_TO_BOTTOM_EPSILON_PX &&
      metrics.bubbleTop - fullBottomShift >= metrics.viewportTop + padding)
  ) {
    return { target: metrics.projectedMaxScrollTop, snapToBottom: true };
  }
  return { target, snapToBottom: false };
}

/**
 * Находит вьюпорт ленты: в первую очередь — явный слот примитива
 * `message-scroller-viewport` (не путается с промежуточными контейнерами, у которых
 * `overflow-x` превращает `overflow-y` в `auto`), иначе — ближайший реально
 * прокручиваемый предок (ленты вне примитива, тестовые стенды).
 */
export function findScrollableFeedViewport(element: HTMLElement | null): HTMLElement | null {
  const slot = element?.closest<HTMLElement>('[data-slot="message-scroller-viewport"]');
  if (slot) return slot;
  let node = element?.parentElement ?? null;
  while (node) {
    const oy = window.getComputedStyle(node).overflowY;
    if (
      (oy === 'auto' || oy === 'scroll' || oy === 'overlay') &&
      node.scrollHeight > node.clientHeight + 1
    ) {
      return node;
    }
    node = node.parentElement;
  }
  return null;
}

/** Активные удержания по вьюпорту — для вложенных/пересекающихся анимаций. */
const holdCounts = new WeakMap<HTMLElement, number>();

/** Пустышка вместо `scrollTo` на время удержания: глушит программные доводки библиотеки. */
const noopScrollTo = (() => undefined) as HTMLElement['scrollTo'];

/** Штатный дескриптор `scrollTop` из цепочки прототипов (Element.prototype). */
function nativeScrollTopDescriptor(el: HTMLElement): PropertyDescriptor | undefined {
  let proto: object | null = Object.getPrototypeOf(el);
  while (proto) {
    const desc = Object.getOwnPropertyDescriptor(proto, 'scrollTop');
    if (desc) return desc;
    proto = Object.getPrototypeOf(proto);
  }
  return undefined;
}

/**
 * Запирает программную прокрутку вьюпорта для всех, кроме анимации:
 * - `scrollTo` — пустышка (доводка «к дну при остатке ≤ 8 px» примитива);
 * - запись `scrollTop` — игнорируется: примитив пишет ЦЕЛЫЙ низ
 *   (`scrollHeight - clientHeight` округлены), и на масштабе 1.25 низ пузыря
 *   дрожал на ±0,5 px относительно sticky-аватара (замер по кадрам, #1241).
 * Чтение `scrollTop` и прокрутка пользователем (колесо, бегунок) работают штатно.
 * Возвращает писателя для анимации (в обход замка).
 */
function lockProgrammaticScroll(viewport: HTMLElement): (value: number) => void {
  const desc = nativeScrollTopDescriptor(viewport);
  const write = (value: number): void => {
    if (desc?.set) desc.set.call(viewport, value);
    else viewport.scrollTop = value;
  };
  const count = holdCounts.get(viewport) ?? 0;
  holdCounts.set(viewport, count + 1);
  if (count === 0) {
    viewport.scrollTo = noopScrollTo;
    if (desc?.get && desc.set) {
      Object.defineProperty(viewport, 'scrollTop', {
        configurable: true,
        get: () => desc.get?.call(viewport) as number,
        set: () => undefined,
      });
    }
  }
  return write;
}

/** Снимает замок прокрутки, когда закончилось последнее удержание вьюпорта. */
function releaseScrollToGuard(viewport: HTMLElement): void {
  const left = (holdCounts.get(viewport) ?? 1) - 1;
  if (left > 0) {
    holdCounts.set(viewport, left);
    return;
  }
  holdCounts.delete(viewport);
  const own = viewport as unknown as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(viewport, 'scrollTo')) delete own.scrollTo;
  if (Object.prototype.hasOwnProperty.call(viewport, 'scrollTop')) delete own.scrollTop;
}

/** Удержание ленты на время анимации: вьюпорт, писатель и снятие удержания. */
export interface FeedScrollHold {
  viewport: HTMLElement;
  /** Единственный разрешённый писатель `scrollTop` на время удержания. */
  setScrollTop: (value: number) => void;
  /** Отдать прокрутку обратно ленте (идемпотентно). */
  release: () => void;
}

/**
 * Делает анимацию раскрытия/сворачивания ЕДИНСТВЕННЫМ хозяином `scrollTop` (#1241).
 * Без этого прокрутку на тех же кадрах двигают ещё два механизма, каждый с
 * опозданием в свой кадр и с целыми пикселями — отсюда «вздрагивание» ленты
 * и отрыв хвостика пузыря от аватара (покадровый замер 04.12.2026):
 * 1. `MessageScroller` переводится в `free-scrolling` (сигнал колеса `deltaY: 0`), а его
 *    записи прокрутки (`scrollTo` и прямой `scrollTop`) на время удержания и
 *    короткий хвост заперты (`lockProgrammaticScroll`);
 * 2. окно ленты (`useFeedWindow`) видит активную анимацию (`bindScrollOwner(..., true)`):
 *    не компенсирует якорь, не прилипает ко дну и не переставляет окно в кадре;
 * 3. жест читателя (колесо, тач, нажатие, клавиши прокрутки) сразу забирает
 *    прокрутку — вызывается `onInterrupt`, замок снимается немедленно.
 * После `release()` лента получает событие `scroll` и пересчитывает якорь и окно.
 */
export function holdFeedScroll(
  element: HTMLElement | null,
  durationMs: number,
  onInterrupt: () => void,
): FeedScrollHold | null {
  const viewport = findScrollableFeedViewport(element);
  if (!viewport) return null;

  releaseScrollOwner(viewport);
  suppressFeedPinBottom(viewport, durationMs + HOLD_TAIL_MS + 100);
  // Сигнал колеса — ДО подписки хозяина, иначе он прервал бы собственную анимацию.
  if (typeof WheelEvent !== 'undefined') {
    viewport.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 0 }));
  }

  const setScrollTop = lockProgrammaticScroll(viewport);

  let released = false;
  let unbind: () => void = () => undefined;
  /** Снятие удержания: штатное — с хвостом против запоздалых доводок,
   *  при перехвате (жест читателя, прыжок к сообщению) — немедленно. */
  const finish = (immediate: boolean): void => {
    if (released) return;
    released = true;
    unbind();
    viewport.dispatchEvent(new Event('scroll'));
    if (immediate) releaseScrollToGuard(viewport);
    else window.setTimeout(() => releaseScrollToGuard(viewport), HOLD_TAIL_MS);
  };
  unbind = bindScrollOwner(
    viewport,
    () => {
      if (released) return;
      onInterrupt();
      finish(true);
    },
    true,
  );
  return { viewport, setScrollTop, release: () => finish(false) };
}

/**
 * Строит план синхронного плавного скролла ДО первого кадра анимации раскрытия:
 * на каждом кадре высота и `scrollTop` интерполируются по одной кривой,
 * полностью исключая рывки, телепортации и «недокрут» на нижнем сообщении.
 */
export function planTranscriptExpandScroll(
  panelEl: HTMLElement,
  viewport: HTMLElement,
  deltaH: number,
): TranscriptScrollPlan | null {
  const bubbleEl = panelEl.closest<HTMLElement>('[data-slot="bubble"]') ?? panelEl.parentElement;
  if (!bubbleEl || deltaH <= 0.5) return null;

  const bubbleRect = bubbleEl.getBoundingClientRect();
  const vpRect = viewport.getBoundingClientRect();
  const maxBefore = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
  const projectedMaxScrollTop = Math.max(0, viewport.scrollHeight + deltaH - viewport.clientHeight);

  const plan = computeTranscriptTargetScrollTop({
    bubbleTop: bubbleRect.top,
    projectedBottom: bubbleRect.bottom + deltaH,
    viewportTop: vpRect.top,
    viewportBottom: vpRect.bottom,
    scrollTop: viewport.scrollTop,
    projectedMaxScrollTop,
  });

  if (!plan) return null;
  const initialBottomGap = Math.max(0, maxBefore - viewport.scrollTop);
  return {
    startScrollTop: viewport.scrollTop,
    endScrollTop: plan.target,
    initialBottomGap,
    snapToBottom: plan.snapToBottom,
    // «Уже у дна» с допуском на целочисленный `scrollHeight` при масштабе 1.25.
    pinBottom: plan.snapToBottom && initialBottomGap <= 1.5,
  };
}
