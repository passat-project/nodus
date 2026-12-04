import {
  holdFeedScroll,
  planTranscriptExpandScroll,
  type FeedScrollHold,
  type TranscriptScrollPlan,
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
 * Принцип «один хозяин»: на время анимации программная прокрутка ленты заперта
 * для всех, кроме неё (`holdFeedScroll`), а сама она пишет `scrollTop` только там,
 * где браузер сам не сделает точнее (округлённые расчёты по целочисленному
 * `scrollHeight` на масштабе 1.25 давали сдвиг ленты на 1 px — замер по кадрам):
 * - сворачивание — `scrollTop` не трогаем вовсе: верх пузыря стоит, поднимается
 *   то, что ниже; у дна браузер точно упирает прокрутку в новый максимум, низ
 *   пузыря с хвостиком стоит у аватара, опускается только верх;
 * - раскрытие середины — тоже без записей: пузырь растёт строго вниз;
 * - раскрытие у дна — низ прижимается записью «заведомо больше максимума»
 *   (браузер упирает её в точный дробный максимум), растёт только верх;
 * - нижний край пузыря уходит за экран — лента плавно доезжает по той же кривой.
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
  /** План прокрутки только для раскрытия у нижнего края; иначе `scrollTop` не пишем. */
  const plan: TranscriptScrollPlan | null =
    expand && viewport ? planTranscriptExpandScroll(outer, viewport, endH - startH) : null;

  /** Прокрутка кадра (после записи высоты — максимум уже новый). */
  const writeScroll = (eased: number): void => {
    if (!hold || !viewport || !plan || !scrollOwned) return;
    if (plan.pinBottom) {
      hold.setScrollTop(viewport.scrollHeight);
    } else if (plan.snapToBottom) {
      const liveMax = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
      hold.setScrollTop(liveMax - plan.initialBottomGap * (1 - eased));
    } else {
      hold.setScrollTop(plan.startScrollTop + (plan.endScrollTop - plan.startScrollTop) * eased);
    }
  };

  /** Применяет кадр: высота → прозрачность → прокрутка (строго в этом порядке).
   *  Высота в кадре — ЦЕЛЫЕ пиксели: браузер округляет `scrollTop` до целых, и при
   *  дробной высоте низ пузыря у дна дрожал на ±0,5 px относительно sticky-аватара
   *  (хвостик «отрывался»). Дробный остаток добирает финальное `auto`. */
  const applyFrame = (eased: number, progress: number): void => {
    outer.style.height = `${Math.round(startH + (endH - startH) * eased)}px`;
    inner.style.opacity = expand
      ? `${Math.min(1, progress * 1.4)}`
      : `${Math.max(0, 1 - progress * 1.35)}`;
    writeScroll(eased);
  };

  /** Финальное состояние покоя и возврат прокрутки ленте. */
  const settle = (): void => {
    outer.style.height = expand ? 'auto' : '0px';
    inner.style.opacity = expand ? '1' : '0';
    writeScroll(1);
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
