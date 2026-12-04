/** Отступ от края вьюпорта ленты при докрутке раскрытого голосового (px). */
export const TRANSCRIPT_VIEWPORT_PADDING_PX = 16;

/** Порог близости к самому дну ленты: если после докрутки до дна остаётся
 *  меньше этого значения — прижимаем ровно в `maxScroll`, чтобы не было
 *  визуального «недокрута» на последнем сообщении. */
const SNAP_TO_BOTTOM_EPSILON_PX = 48;

/** Параметры расчёта сдвига `scrollTop` ленты при раскрытии транскрибации. */
export interface TranscriptExpandMetrics {
  /** Верхняя координата пузыря в окне после раскрытия. */
  bubbleTop: number;
  /** Нижняя координата пузыря в окне после раскрытия. */
  bubbleBottom: number;
  /** Верхняя координата вьюпорта ленты. */
  viewportTop: number;
  /** Нижняя координата вьюпорта ленты. */
  viewportBottom: number;
  /** Текущий `scrollTop` вьюпорта. */
  scrollTop: number;
  /** Максимально возможный `scrollTop` (`scrollHeight - clientHeight`). */
  maxScrollTop: number;
  /** Отступ от края вьюпорта (по умолчанию 16 px). */
  padding?: number;
}

/**
 * Вычисляет целевой `scrollTop` ленты при раскрытии транскрибации (#1241):
 * - если раскрытый пузырь целиком помещается в окне (`bubbleBottom + padding <= viewportBottom`)
 *   → возвращает `null` (скролл не трогаем, кнопка `^` остаётся ровно в точке клика);
 * - если нижняя часть раскрытого текста вышла за край ленты → докручивает вниз
 *   ровно до полного показа (+padding), а у последнего сообщения прижимает ровно
 *   в `maxScrollTop` (без «недокрута»), не уводя верх пузыря за верх вьюпорта.
 */
export function computeTranscriptTargetScrollTop(metrics: TranscriptExpandMetrics): number | null {
  const padding = metrics.padding ?? TRANSCRIPT_VIEWPORT_PADDING_PX;
  const overflowBottom = metrics.bubbleBottom + padding - metrics.viewportBottom;
  if (overflowBottom <= 0.5) return null;

  const maxDownShift = Math.max(0, metrics.bubbleTop - (metrics.viewportTop + padding));
  const shift = Math.min(overflowBottom, maxDownShift);
  if (shift <= 0.5) return null;

  const target = Math.min(metrics.maxScrollTop, metrics.scrollTop + shift);
  // Для самого нижнего сообщения не оставляем крошечный зазор до дна ленты.
  if (
    metrics.maxScrollTop - target <= SNAP_TO_BOTTOM_EPSILON_PX &&
    metrics.bubbleTop - (metrics.maxScrollTop - metrics.scrollTop) >= metrics.viewportTop + padding
  ) {
    return metrics.maxScrollTop;
  }
  return target;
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

/** Помечает вьюпорт ленты флагом одноразового пропуска `pinBottom` (#1241),
 *  чтобы `useFeedWindow` не утянул пузырь вверх из-под курсора мыши. */
export function suppressFeedPinOnce(element: HTMLElement | null): void {
  const viewport = findScrollableFeedViewport(element);
  if (viewport) viewport.dataset.noPinOnce = '1';
}

/**
 * Синхронная pre-paint корректировка скролла ленты в момент раскрытия блока
 * расшифровки (вызывается в `useLayoutEffect` ДО `ResizeObserver` и Paint):
 * - если блок вылез за нижний край ленты — сразу ставит целевой `scrollTop`;
 * - если блок поместился внутри экрана — ставит `noPinOnce`, чтобы
 *   `useFeedWindow` не утащил кнопку `^` вверх даже при прижатой ко дну ленте.
 */
export function syncViewportOnTranscriptExpand(panelEl: HTMLElement): void {
  const bubbleEl = panelEl.closest<HTMLElement>('[data-slot="bubble"]') ?? panelEl.parentElement;
  const viewport = findScrollableFeedViewport(bubbleEl);
  if (!bubbleEl || !viewport) return;

  const bubbleRect = bubbleEl.getBoundingClientRect();
  const vpRect = viewport.getBoundingClientRect();
  const maxScrollTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
  const target = computeTranscriptTargetScrollTop({
    bubbleTop: bubbleRect.top,
    bubbleBottom: bubbleRect.bottom,
    viewportTop: vpRect.top,
    viewportBottom: vpRect.bottom,
    scrollTop: viewport.scrollTop,
    maxScrollTop,
  });

  if (target === null) {
    // Пузырь целиком помещается — запрещаем `pinBottom` сдвигать его вверх.
    viewport.dataset.noPinOnce = '1';
    return;
  }

  // Пузырь вылез вниз — прокручиваем синхронно до paint; если цель не самое дно,
  // запрещаем `pinBottom` перекручивать ниже рассчитанной позиции.
  if (maxScrollTop - target > 1) {
    viewport.dataset.noPinOnce = '1';
  }
  viewport.scrollTop = target;
}
