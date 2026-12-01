/**
 * Анимация программной прокрутки ленты: перелёт к цели и доводка по живой
 * геометрии. Хозяин прокрутки и уступка читателю — `scroll-owner.ts`; цель и
 * её геометрия — `scroll-target.ts`; публичная точка — `scroll-jump.ts`.
 */

import { bindScrollOwner, releaseScrollOwner } from './scroll-owner.js';
import { resolveTarget, type ScrollIntoViewOptions } from './scroll-target.js';

/** Длительность собственной плавной прокрутки (нативная не корректируется). */
const SMOOTH_SCROLL_MS = 320;
/** Дольше этого анимация не длится даже на гигантской истории: пользователь
 *  не ждёт; скорость растёт, но перелёт остаётся видимым движением. */
const MAX_SMOOTH_SCROLL_MS = 640;
/** Комфортная скорость длинного перелёта: мс = расстояние / 10 px за мс. */
const SMOOTH_PX_PER_MS = 10;
/** Потолок дополнительных этапов перелёта: каждый дотягивает окно ленты до
 *  блока цели и проходит остаток. Хватает с избытком: после первого строка
 *  цели смонтирована, и ведёт уже живая геометрия. */
const MAX_APPROACH_STAGES = 3;
/** Доводка живёт столько кадров (~0,5 с). */
const SETTLE_FRAMES = 30;
/** Доводка ждёт строку цели столько кадров: окно ленты монтирует её на кадр
 *  позже перелёта, а гаснувшая доводка уже ничего не исправит. */
const SETTLE_MISSING_FRAMES = 8;

/** Длительность: база 320 мс на близких прыжках, на длинных — растёт, но
 *  упирается в потолок 640 мс (гигантский чат не «едет вечность»). */
export function smoothDurationFor(distance: number): number {
  return Math.min(
    MAX_SMOOTH_SCROLL_MS,
    Math.max(SMOOTH_SCROLL_MS, Math.abs(distance) / SMOOTH_PX_PER_MS),
  );
}

interface SmoothHooks {
  afterScroll?: () => void;
  onDone?: () => void;
  /** Перелёт к цели вне окна ленты: `live` — строка цели смонтирована,
   *  `mount` — окно дотягивается до её блока. */
  approach?: { live: () => boolean; mount: () => void };
}

/**
 * Собственная плавная анимация scrollTop (#845): цель — функция, считается
 * КАЖДЫЙ кадр (easeOutCubic, 320–640 мс по расстоянию), null — цель исчезла,
 * замираем. Одна механика и для плашки, и для конца ленты: нативная
 * `behavior:'smooth'` целится один раз по оценочной геометрии и промахивается.
 *
 * Длительность зависит от расстояния, но с потолком (320 → 640 мс): близкий
 * прыжок — привычные 0,3 с, гигантская история — быстрее, но всё же видимым
 * движением, без мгновенного телепорта. Системное «меньше движения» портал НЕ
 * гасит (#1035): веб ведёт себя как десктопная оболочка.
 */
export function smoothScrollTop(
  container: HTMLElement,
  target: () => number | null,
  hooks: SmoothHooks = {},
): void {
  releaseScrollOwner(container); // новый перелёт — прежний и его доводка останавливаются
  let startTop = container.scrollTop;
  const first = target();
  if (first === null) return;
  let duration = smoothDurationFor(first - startTop);
  let startedAt = performance.now();
  let stages = 0;
  let stopped = false;
  let unbind = (): void => undefined;
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    unbind();
  };
  unbind = bindScrollOwner(container, stop);
  const step = (): void => {
    if (stopped) return;
    const want = target();
    if (want === null) {
      stop();
      return;
    }
    const t = Math.min(1, (performance.now() - startedAt) / duration);
    const ease = 1 - (1 - t) ** 3;
    container.scrollTop = startTop + (want - startTop) * ease;
    hooks.afterScroll?.();
    if (t < 1) {
      requestAnimationFrame(step);
      return;
    }
    // Этап кончился, а строка цели так и не смонтирована: таблица окна
    // оценочная — в пути окно измеряло блоки, и цель «уплыла» дальше. Окно
    // дотягивается до блока цели, остаток проходится новым этапом — уже по
    // живой геометрии строки.
    const approach = hooks.approach;
    if (approach && !approach.live() && stages < MAX_APPROACH_STAGES) {
      stages += 1;
      approach.mount();
      startTop = container.scrollTop;
      startedAt = performance.now();
      duration = smoothDurationFor((target() ?? startTop) - startTop);
      requestAnimationFrame(step);
      return;
    }
    container.scrollTop = target() ?? container.scrollTop; // снап по живой геометрии
    hooks.afterScroll?.();
    stop();
    hooks.onDone?.();
  };
  requestAnimationFrame(step);
}

/** Доводка по живой геометрии: короткая rAF-петля (~0,5 с), гаснет сама;
 *  читатель, взявший прокрутку, прерывает её немедленно (`scroll-owner.ts`).
 *  Строки цели нет в DOM — ждёт её несколько кадров (окно ленты монтирует
 *  строку на кадр позже), затем гаснет. У конца ленты доводке нечего править:
 *  цель сидит ниже места посадки, а дальше конца прокрутки нет. */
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
    const c = container.getBoundingClientRect();
    const r = node.getBoundingClientRect();
    const want =
      options.align === 'start'
        ? c.top + (options.margin ?? 0)
        : c.top + (container.clientHeight - r.height) / 2;
    const delta = r.top - want;
    const max = Math.max(0, container.scrollHeight - container.clientHeight);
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
