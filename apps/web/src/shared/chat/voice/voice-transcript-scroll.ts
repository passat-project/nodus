/** Отступ от края вьюпорта ленты при докрутке раскрытого голосового (px). */
export const TRANSCRIPT_VIEWPORT_PADDING_PX = 12;

/** Длительность сопровождения CSS-анимации раскрытия (чуть длиннее 200 мс transition). */
const FOLLOW_ANIMATION_MS = 240;

/** Параметры расчёта корректировки `scrollTop` при раскрытии блока расшифровки. */
export interface TranscriptScrollMetrics {
  /** Верхняя координата пузыря до раскрытия (фиксируем кнопку `^` под курсором). */
  anchorTop: number;
  /** Текущая верхняя координата пузыря в окне. */
  bubbleTop: number;
  /** Текущая нижняя координата пузыря в окне. */
  bubbleBottom: number;
  /** Верхняя координата скроллируемой ленты. */
  viewportTop: number;
  /** Нижняя координата скроллируемой ленты. */
  viewportBottom: number;
  /** Запас от краёв вьюпорта (по умолчанию 12 px). */
  padding?: number;
}

/**
 * Вычисляет дельту `scrollTop` ленты при раскрытии транскрибации (#1241):
 * 1. Если раскрытый пузырь вылезает ниже нижней границы ленты (например,
 *    самое нижнее сообщение) — докручивает вниз ровно на величину выхода
 *    плюс `padding`, не уводя верх пузыря (с кнопкой `^`) за верх ленты.
 * 2. Если пузырь целиком помещается ниже, но `pinBottom` ленты утянул его
 *    вверх из-под курсора — возвращает `scrollTop` к `anchorTop`, чтобы
 *    кнопка «Свернуть текст» осталась ровно в точке клика.
 */
export function computeTranscriptScrollDelta(metrics: TranscriptScrollMetrics): number {
  const padding = metrics.padding ?? TRANSCRIPT_VIEWPORT_PADDING_PX;
  const overflowBottom = metrics.bubbleBottom + padding - metrics.viewportBottom;

  if (overflowBottom > 0.5) {
    // Докручиваем вниз так, чтобы весь раскрытый текст был виден, но верх
    // пузыря (кнопка `^`) не ушёл за верхний край ленты.
    const maxDownShift = Math.max(0, metrics.bubbleTop - (metrics.viewportTop + padding));
    return Math.min(overflowBottom, maxDownShift);
  }

  // Пузырь помещается по высоте: если `pinBottom` сдвинул его вверх,
  // компенсируем сдвиг (но не выталкиваем нижний край за пределы вьюпорта).
  const pulledUp = metrics.anchorTop - metrics.bubbleTop;
  if (pulledUp > 0.5) {
    const roomBelow = Math.max(0, metrics.viewportBottom - padding - metrics.bubbleBottom);
    const restore = Math.min(pulledUp, roomBelow);
    return restore > 0.5 ? -restore : 0;
  }

  return 0;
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
 * Сопровождает 200 мс анимацию раскрытия транскрибации: на каждом кадре
 * удерживает кнопку `^` на месте (для средних/верхних сообщений) либо плавно
 * докручивает ленту до полного показа текста (для сообщений у нижнего края).
 * Возвращает функцию отмены при размонтировании или быстром сворачивании.
 */
export function followTranscriptExpand(panelEl: HTMLElement, anchorTop: number): () => void {
  const bubbleEl = panelEl.closest<HTMLElement>('[data-slot="bubble"]') ?? panelEl.parentElement;
  const viewport = findScrollableFeedViewport(bubbleEl);
  if (!bubbleEl || !viewport) return () => undefined;

  let cancelled = false;
  let rafId: number | null = null;
  const startedAt = performance.now();

  const adjust = () => {
    if (cancelled) return;
    const bubbleRect = bubbleEl.getBoundingClientRect();
    const vpRect = viewport.getBoundingClientRect();
    const delta = computeTranscriptScrollDelta({
      anchorTop,
      bubbleTop: bubbleRect.top,
      bubbleBottom: bubbleRect.bottom,
      viewportTop: vpRect.top,
      viewportBottom: vpRect.bottom,
    });
    if (Math.abs(delta) > 0.5) {
      viewport.scrollTop += delta;
    }
  };

  const tick = () => {
    if (cancelled) return;
    adjust();
    if (performance.now() - startedAt < FOLLOW_ANIMATION_MS) {
      rafId = window.requestAnimationFrame(tick);
    } else {
      rafId = null;
    }
  };

  rafId = window.requestAnimationFrame(tick);
  const onTransitionEnd = (event: TransitionEvent) => {
    if (event.target === panelEl) adjust();
  };
  panelEl.addEventListener('transitionend', onTransitionEnd);

  return () => {
    cancelled = true;
    if (rafId !== null) window.cancelAnimationFrame(rafId);
    panelEl.removeEventListener('transitionend', onTransitionEnd);
  };
}
