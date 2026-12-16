/**
 * Анимация программной прокрутки ленты: один непрерывный плавный перелёт
 * (модель Telegram `fastSmoothScroll`) и короткая доводка по живой геометрии.
 * Хозяин прокрутки и уступка читателю — `scroll-owner.ts`; цель и её геометрия —
 * `scroll-target.ts`; публичная точка — `scroll-jump.ts`.
 */

import { bindScrollOwner, releaseScrollOwner } from './scroll-owner.js';
import { resolveTarget, type ScrollIntoViewOptions } from './scroll-target.js';

/** Минимальная и максимальная длительность плавного перелёта (мс):
 *  короткий прыжок — 240 мс (бодро), полный перелёт на ~1.25 экрана — до
 *  420 мс с бархатным замедлением (`easeOutCubic`), как в Telegram. */
const MIN_SMOOTH_SCROLL_MS = 240;
const MAX_SMOOTH_SCROLL_MS = 420;
const SMOOTH_MS_PER_PX = 0.16;

/** Границы дистанции видимого доезда при дальнем перелёте (модель Telegram
 *  `maxDistance`): ~1.25 высоты экрана, но в пределах [600, 1200] px —
 *  достаточно для чёткого плавного движения в нужную сторону и полностью
 *  помещается в заранее смонтированное окно без единой пересборки DOM в полёте. */
const FAST_JUMP_MIN_PX = 600;
const FAST_JUMP_MAX_PX = 1200;
const FAST_JUMP_VIEWPORT_FACTOR = 1.25;

/** Запас окна сверх дистанции видимого доезда (px), чтобы при старте
 *  пред-прыжка за экраном уже лежали реальные блоки, а не распорка. */
export const FAST_JUMP_OVERSCAN_BUFFER_PX = 500;

/** Доводка живёт столько кадров (~0,5 с). */
const SETTLE_FRAMES = 30;
/** Доводка ждёт строку цели столько кадров. */
const SETTLE_MISSING_FRAMES = 8;

/** Дистанция видимого плавного доезда (px) для контейнера ленты. */
export function fastJumpDistance(container: HTMLElement): number {
  return Math.min(
    FAST_JUMP_MAX_PX,
    Math.max(FAST_JUMP_MIN_PX, Math.round(container.clientHeight * FAST_JUMP_VIEWPORT_FACTOR)),
  );
}

/** Длительность плавного перелёта (мс): 240 мс на коротких дистанциях,
 *  до 420 мс на полном перелёте — одно движение без затягивания. */
export function smoothDurationFor(distance: number): number {
  return Math.min(
    MAX_SMOOTH_SCROLL_MS,
    Math.max(
      MIN_SMOOTH_SCROLL_MS,
      Math.round(MIN_SMOOTH_SCROLL_MS + Math.abs(distance) * SMOOTH_MS_PER_PX),
    ),
  );
}

interface SmoothHooks {
  /** Вызывается по завершении анимации (и после `stop`, если нужно синхронизировать окно). */
  onDone?: () => void;
  /** Вызывается ПОСЛЕ завершения или прерывания — синхронизация окна ленты. */
  afterScroll?: () => void;
}

/**
 * Собственная плавная анимация `scrollTop` (#845, модель Telegram):
 * цель — функция, пересчитывается каждый кадр по живой геометрии (`easeOutCubic`,
 * 240–420 мс). Пока анимация идёт (`scroll-owner.ts` держит контейнер), окно
 * ленты НЕ переставляется (`isScrollAnimating`) — 0 перемонтирований DOM, чистые
 * 60 fps. По окончании анимации снимается блокировка хозяина, вызывается
 * `afterScroll` (один раз!) и `onDone`. При перехвате читателем (колесо, тач,
 * бегунок, клавиши) анимация немедленно останавливается, `onDone` не зовётся.
 * Системное «меньше движения» портал НЕ гасит (#1035).
 */
export function smoothScrollTop(
  container: HTMLElement,
  target: () => number | null,
  hooks: SmoothHooks = {},
): void {
  releaseScrollOwner(container); // новый перелёт — прежний и его доводка останавливаются
  const startTop = container.scrollTop;
  const first = target();
  if (first === null) return;
  const duration = smoothDurationFor(first - startTop);
  const startedAt = performance.now();
  let stopped = false;
  let unbind = (): void => undefined;
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    unbind();
  };
  unbind = bindScrollOwner(container, stop, true);
  const step = (): void => {
    if (stopped) return;
    const want = target();
    if (want === null) {
      stop();
      hooks.afterScroll?.();
      return;
    }
    const t = Math.min(1, (performance.now() - startedAt) / duration);
    // easeOutCubic: энергичный вход (ощущение прилёта издалека) и равномерное,
    // бархатное замедление к точной посадке — как в Telegram.
    const ease = 1 - (1 - t) ** 3;
    container.scrollTop = startTop + (want - startTop) * ease;
    if (t < 1) {
      requestAnimationFrame(step);
      return;
    }
    container.scrollTop = target() ?? container.scrollTop; // точный снап по живой геометрии
    stop();
    hooks.afterScroll?.();
    hooks.onDone?.();
  };
  requestAnimationFrame(step);
}

/** Доводка по живой геометрии: короткая rAF-петля (~0,5 с), гаснет сама;
 *  читатель, взявший прокрутку, прерывает её немедленно (`scroll-owner.ts`).
 *  Поправляет прокрутку, только если после посадки рядом с целью догрузилась
 *  картинка или превью (сдвиг > 2 px). У конца ленты доводка гаснет сразу. */
export function settleByGeometry(
  el: HTMLElement | (() => HTMLElement | null),
  container: HTMLElement,
  options: ScrollIntoViewOptions,
): void {
  let frames = 0;
  let missing = 0;
  let stopped = false;
  let unbind = (): void => undefined;
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    unbind();
  };
  unbind = bindScrollOwner(container, stop);
  const tick = (): void => {
    const node = resolveTarget(el);
    if (stopped || frames > SETTLE_FRAMES || missing > SETTLE_MISSING_FRAMES) {
      stop();
      return;
    }
    frames += 1;
    if (!node) {
      missing += 1;
      requestAnimationFrame(tick);
      return;
    }
    missing = 0;
    const max = Math.max(0, container.scrollHeight - container.clientHeight);
    // Пользовательская функция цели (например, `resolveUnreadAnchorScroll`, #1611):
    // при поздней догрузке медиа без размеров удерживает точный низ, пока хвост
    // помещается в экран, либо переключается на контекстный отступ над плашкой.
    if (options.resolveScrollTop) {
      const targetTop = options.resolveScrollTop(node, container);
      if (targetTop !== null) {
        const clamped = Math.min(Math.max(targetTop, 0), max);
        if (Math.abs(clamped - container.scrollTop) > 1) {
          container.scrollTop = clamped;
          options.afterScroll?.();
        }
      }
      requestAnimationFrame(tick);
      return;
    }
    const c = container.getBoundingClientRect();
    const r = node.getBoundingClientRect();
    const want =
      options.align === 'start'
        ? c.top + (options.margin ?? 0)
        : c.top + (container.clientHeight - r.height) / 2;
    const delta = r.top - want;
    // У низа ленты цель нельзя поднять выше места посадки: гаснем сразу и
    // оставляем низ ленте — иначе входящее сообщение в эти полсекунды доводка
    // «отклеивала» бы от низа, возвращая прежнюю цель на её место.
    if (delta > 2 && container.scrollTop >= max - 1) {
      stop();
      return;
    }
    if (Math.abs(delta) > 2) {
      container.scrollTop = Math.min(Math.max(container.scrollTop + delta, 0), max);
      options.afterScroll?.();
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
