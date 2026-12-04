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
 * Находит вьюпорт ленты — ближайший предок с вертикальной прокруткой
 * (`overflow-y: auto|scroll|overlay`), даже если сейчас лента ещё не переполнена:
 * удержание должно работать и в коротком чате, который станет прокручиваемым
 * по ходу раскрытия.
 */
export function findScrollableFeedViewport(element: HTMLElement | null): HTMLElement | null {
  let node = element?.parentElement ?? null;
  while (node) {
    const oy = window.getComputedStyle(node).overflowY;
    if (oy === 'auto' || oy === 'scroll' || oy === 'overlay') return node;
    node = node.parentElement;
  }
  return null;
}

/** Активные удержания по вьюпорту — для вложенных/пересекающихся анимаций. */
const holdCounts = new WeakMap<HTMLElement, number>();

/** Пустышка вместо `scrollTo` на время удержания: глушит программные доводки библиотеки. */
const noopScrollTo = (() => undefined) as HTMLElement['scrollTo'];

/** Снимает перехват `scrollTo`, когда закончилось последнее удержание вьюпорта. */
function releaseScrollToGuard(viewport: HTMLElement): void {
  const left = (holdCounts.get(viewport) ?? 1) - 1;
  if (left > 0) {
    holdCounts.set(viewport, left);
    return;
  }
  holdCounts.delete(viewport);
  if (Object.prototype.hasOwnProperty.call(viewport, 'scrollTo')) {
    delete (viewport as { scrollTo?: unknown }).scrollTo;
  }
}

/** Удержание ленты на время анимации: вьюпорт и снятие удержания. */
export interface FeedScrollHold {
  viewport: HTMLElement;
  /** Отдать прокрутку обратно ленте (идемпотентно). */
  release: () => void;
}

/**
 * Делает анимацию раскрытия/сворачивания ЕДИНСТВЕННЫМ хозяином `scrollTop` (#1241).
 * Без этого прокрутку на тех же кадрах двигают ещё три механизма, и каждый с
 * опозданием в свой кадр — отсюда «вздрагивание» ленты и «дыхание» пузыря:
 * 1. `MessageScroller` переводится в `free-scrolling` (сигнал колеса `deltaY: 0`), а его
 *    программные доводки `scrollTo` (прыжок к дну при остатке ≤ 8 px) на время
 *    удержания и короткий хвост гасятся пустышкой;
 * 2. окно ленты (`useFeedWindow`) видит активную анимацию (`bindScrollOwner(..., true)`):
 *    не компенсирует якорь, не прилипает ко дну и не переставляет окно в кадре;
 * 3. жест читателя (колесо, тач, нажатие, клавиши прокрутки) сразу забирает
 *    прокрутку — вызывается `onInterrupt`, анимация перестаёт писать `scrollTop`.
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

  holdCounts.set(viewport, (holdCounts.get(viewport) ?? 0) + 1);
  viewport.scrollTo = noopScrollTo;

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
  return { viewport, release: () => finish(false) };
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
  return {
    startScrollTop: viewport.scrollTop,
    endScrollTop: plan.target,
    initialBottomGap: Math.max(0, maxBefore - viewport.scrollTop),
    snapToBottom: plan.snapToBottom,
  };
}

/**
 * Конечный `scrollTop` при сворачивании блока высотой `collapseH` (#1241):
 * - запас прокрутки ниже экрана есть — верх пузыря стоит на месте, поднимается
 *   то, что ниже (кнопка «^» не уходит из-под курсора);
 * - запаса не хватает (пузырь у дна) — лента плавно опускается ровно настолько,
 *   насколько нужно, без упора в край и без поздней доводки браузером;
 * - остаток до дна ≤ 8 px съедается сразу, чтобы библиотека потом не прыгнула.
 */
export function computeCollapseEndScrollTop(
  scrollTop: number,
  maxScrollTop: number,
  collapseH: number,
): number {
  const gap = Math.max(0, maxScrollTop - scrollTop);
  let finalGap = Math.max(0, gap - collapseH);
  if (finalGap <= FEED_BOTTOM_STICK_PX) finalGap = 0;
  return Math.max(0, maxScrollTop - collapseH - finalGap);
}
