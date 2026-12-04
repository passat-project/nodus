import {
  computeCollapseEndScrollTop,
  holdFeedScroll,
  planTranscriptExpandScroll,
  type FeedScrollHold,
} from './voice-transcript-scroll.js';

/** Длительность плавного раскрытия блока расшифровки (мс). */
export const EXPAND_DURATION_MS = 220;
/** Длительность плавного сворачивания блока расшифровки (мс). */
export const COLLAPSE_DURATION_MS = 200;

/** Плавное замедление (`easeOutCubic`) — общий характер движения Битрикс/Telegram. */
function easeOutCubic(t: number): number {
  return 1 - (1 - t) ** 3;
}

/** Есть ли у пользователя системная настройка «уменьшить движение». */
function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/** Узлы блока расшифровки, которыми управляет анимация. */
export interface TranscriptPanelNodes {
  /** Внешний контейнер `overflow-hidden`, чья высота анимируется `0 ↔ H`. */
  outer: HTMLElement;
  /** Внутренний контент (с отступом `pt-2`), по нему меряется полная высота. */
  inner: HTMLElement;
}

/**
 * Запускает покадровую анимацию раскрытия/сворачивания блока расшифровки (#1241)
 * и возвращает функцию отмены (повторный клик посреди анимации, размонтирование).
 *
 * Принцип «один хозяин, одна кривая»: на время анимации лента отдана ей целиком
 * (`holdFeedScroll`), и на КАЖДОМ кадре сначала пишется высота, затем `scrollTop`,
 * оба по одной кривой и от заранее посчитанных начала и конца. Браузер, примитив
 * `MessageScroller` и окно ленты в эти кадры ничего не двигают, поэтому нет
 * ни рывка ленты, ни «дыхания» пузыря, ни поздней доводки после последнего кадра.
 * - раскрытие: пузырь растёт строго вниз; у нижнего пузыря лента плавно
 *   едет вслед за низом (`planTranscriptExpandScroll`);
 * - сворачивание: верх пузыря стоит на месте, пока ниже есть запас прокрутки;
 *   у дна лента опускается ровно на нужную величину (`computeCollapseEndScrollTop`).
 */
export function animateTranscriptPanel(
  { outer, inner }: TranscriptPanelNodes,
  expand: boolean,
): () => void {
  const durationMs = expand ? EXPAND_DURATION_MS : COLLAPSE_DURATION_MS;
  const startH = outer.getBoundingClientRect().height;
  // Дробная высота (масштаб интерфейса 1.25): финальное `auto` совпадает до долей пикселя.
  const endH = expand ? inner.getBoundingClientRect().height : 0;

  /** Пока true — анимация ведёт `scrollTop`; жест читателя забирает прокрутку себе. */
  let scrollOwned = true;
  const hold: FeedScrollHold | null = holdFeedScroll(outer, durationMs, () => {
    scrollOwned = false;
  });
  const viewport = hold?.viewport ?? null;
  const startScroll = viewport?.scrollTop ?? 0;
  let endScroll = startScroll;
  if (viewport) {
    if (expand) {
      const plan = planTranscriptExpandScroll(outer, viewport, endH - startH);
      if (plan) endScroll = plan.endScrollTop;
    } else {
      const maxScroll = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
      endScroll = computeCollapseEndScrollTop(startScroll, maxScroll, startH);
    }
  }

  /** Применяет кадр: высота → прозрачность → прокрутка (строго в этом порядке). */
  const applyFrame = (eased: number, progress: number): void => {
    outer.style.height = `${startH + (endH - startH) * eased}px`;
    inner.style.opacity = expand
      ? `${Math.min(1, progress * 1.4)}`
      : `${Math.max(0, 1 - progress * 1.35)}`;
    if (viewport && scrollOwned) {
      viewport.scrollTop = startScroll + (endScroll - startScroll) * eased;
    }
  };

  /** Финальное состояние покоя и возврат прокрутки ленте. */
  const settle = (): void => {
    outer.style.height = expand ? 'auto' : '0px';
    inner.style.opacity = expand ? '1' : '0';
    if (viewport && scrollOwned) viewport.scrollTop = endScroll;
    hold?.release();
  };

  if (prefersReducedMotion() || Math.abs(endH - startH) <= 0.5) {
    settle();
    return () => undefined;
  }

  outer.style.height = `${startH}px`;
  let frame = 0;
  let startedAt: number | null = null;
  const step = (now: number): void => {
    // Отсчёт — от первого кадра: прогресс не уходит в минус и не прыгает.
    if (startedAt === null) startedAt = now;
    const progress = Math.max(0, Math.min(1, (now - startedAt) / durationMs));
    if (progress >= 1) {
      frame = 0;
      settle();
      return;
    }
    applyFrame(easeOutCubic(progress), progress);
    frame = window.requestAnimationFrame(step);
  };
  frame = window.requestAnimationFrame(step);

  return () => {
    if (frame !== 0) window.cancelAnimationFrame(frame);
    frame = 0;
    hold?.release();
  };
}
