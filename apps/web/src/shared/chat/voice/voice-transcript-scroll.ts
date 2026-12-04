import { suppressFeedPinBottom } from '../scroll-owner.js';

/** Отступ от края вьюпорта ленты при докрутке раскрытого голосового (px). */
export const TRANSCRIPT_VIEWPORT_PADDING_PX = 16;

/** Порог близости к дну ленты: если после докрутки до дна остаётся меньше
 *  этого значения — докручиваем ровно до самого дна без визуального зазора. */
const SNAP_TO_BOTTOM_EPSILON_PX = 56;

/** Параметры расчёта плавного скролла ленты ДО старта анимации раскрытия. */
export interface TranscriptExpandMetrics {
  /** Верхняя координата пузыря до раскрытия. */
  bubbleTop: number;
  /** Нижняя координата пузыря ПОСЛЕ раскрытия (`currentBottom + targetHeight`). */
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
  viewport: HTMLElement;
  startScrollTop: number;
  endScrollTop: number;
  /** Исходный зазор до дна ленты до старта анимации (`maxBefore - startScrollTop`). */
  initialBottomGap: number;
  /** Прижать ровно в `scrollHeight - clientHeight` по ходу анимации (для последнего сообщения). */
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
  if (
    metrics.projectedMaxScrollTop - target <= SNAP_TO_BOTTOM_EPSILON_PX &&
    metrics.bubbleTop - fullBottomShift >= metrics.viewportTop + padding
  ) {
    return { target: metrics.projectedMaxScrollTop, snapToBottom: true };
  }
  return { target, snapToBottom: false };
}

/** Находит ближайший вертикально скроллируемый предок (вьюпорт ленты чата). */
export function findScrollableFeedViewport(element: HTMLElement | null): HTMLElement | null {
  let node = element?.parentElement ?? null;
  while (node) {
    const style = window.getComputedStyle(node);
    const oy = style.overflowY;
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

/**
 * Временно освобождает ленту от принудительного автоприлипания ко дну на время
 * плавной анимации раскрытия/сворачивания (#1241):
 * 1. Переводит `@shadcn/react/message-scroller` из режима `following-bottom`
 *    в `free-scrolling` (иначе его внутренний `ResizeObserver` мгновенно тянет
 *    ленту вниз, заставляя любой пузырь расширяться вверх);
 * 2. Ставит `dataset.noPinUntil` для `useFeedWindow`, чтобы два движка не
 *    спорили за `scrollTop` во время анимации.
 */
export function releaseFeedAutoScroll(
  element: HTMLElement | null,
  durationMs: number,
): HTMLElement | null {
  const viewport = findScrollableFeedViewport(element);
  if (!viewport) return null;
  suppressFeedPinBottom(viewport, durationMs + 80);
  // Сигнал `onWheel` переводит машину состояний MessageScroller в free-scrolling
  // без фактической прокрутки (`deltaY: 0`).
  if (typeof WheelEvent !== 'undefined') {
    viewport.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 0 }));
  }
  return viewport;
}

/**
 * Строит план синхронного плавного скролла ДО первого кадра анимации раскрытия:
 * на каждом кадре `rAF` высота и `scrollTop` интерполируются по одной кривой,
 * полностью исключая рывки, телепортации и «недокрут» на нижнем сообщении.
 */
export function planTranscriptExpandScroll(
  panelEl: HTMLElement,
  targetHeight: number,
  durationMs: number,
): TranscriptScrollPlan | null {
  const bubbleEl = panelEl.closest<HTMLElement>('[data-slot="bubble"]') ?? panelEl.parentElement;
  const viewport = releaseFeedAutoScroll(bubbleEl, durationMs);
  if (!bubbleEl || !viewport) return null;

  const bubbleRect = bubbleEl.getBoundingClientRect();
  const vpRect = viewport.getBoundingClientRect();
  const currentHeight = panelEl.getBoundingClientRect().height;
  const deltaH = Math.max(0, targetHeight - currentHeight);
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
  const maxBefore = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
  return {
    viewport,
    startScrollTop: viewport.scrollTop,
    endScrollTop: plan.target,
    initialBottomGap: Math.max(0, maxBefore - viewport.scrollTop),
    snapToBottom: plan.snapToBottom,
  };
}
