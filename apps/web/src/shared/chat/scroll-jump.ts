/**
 * Прыжок к сообщению в ленте — публичная точка для хозяев ленты (стрелка
 * «вниз», цитата, закреп, якорь непрочитанных). Решение «видно/не видно»,
 * кламп низа и геометрия цели — `scroll-target.ts`; анимация перелёта и
 * доводка — `scroll-motion.ts`; хозяин прокрутки и уступка читателю —
 * `scroll-owner.ts`.
 */

import { settleByGeometry, smoothScrollTop } from './scroll-motion.js';
import { releaseScrollOwner } from './scroll-owner.js';
import {
  isMessageFullyVisible,
  resolveTarget,
  scrollTopFor,
  type RevealOutcome,
  type ScrollIntoViewOptions,
} from './scroll-target.js';

export { smoothDurationFor } from './scroll-motion.js';
export { isMessageFullyVisible, scrollTopFor } from './scroll-target.js';
export type { RevealOutcome, ScrollIntoViewOptions } from './scroll-target.js';

/**
 * Показать цель: 'visible' — уже видна целиком (скролл не трогаем);
 * 'scrolled' — плавный центрирующий скролл внутри контейнера с клампом.
 * Возвращает исход, чтобы вызывающий не решил «скролл = всегда».
 */
export function revealMessage(el: HTMLElement, container: HTMLElement): RevealOutcome {
  if (isMessageFullyVisible(el, container)) return 'visible';
  scrollMessageIntoView(el, container, { align: 'center', behavior: 'smooth' });
  return 'scrolled';
}

/** Плавный скролл в конец ленты (стрелка без плашки: всё прочитано или
 *  лента без границы). Та же анимация, что у переезда плашки, — иначе
 *  повторное нажатие стрелки телепортировало ленту (#845, фидбек владельца). */
export function scrollToEndSmooth(container: HTMLElement): void {
  smoothScrollTop(container, () => Math.max(0, container.scrollHeight - container.clientHeight));
}

/**
 * Программный скролл к сообщению ВНУТРИ контейнера с клампом [0, maxScroll]
 * (раунд 4). Канон для ВСЕХ якорных скроллов чата (якорь непрочитанных,
 * jump-цель открытия, стрелка «вниз»): примитивный scrollToMessage при
 * align:start/center ДОРАЩИВАЕТ спейсер ПОД контентом, когда цель в последнем
 * экране, — между последним пузырём и композером вырастает пустота, которая
 * не смывается обычной прокруткой (вердикт владельца раунд 4: «огромный
 * зазор под Просмотрено»). Кламп держит низ ленты прижатым к низу области.
 *
 * Доводка: высота ленты живая (вложения, шрифт, окно ленты меряет блоки),
 * поэтому первый скролл может сесть неточно; короткая rAF-петля (~0.5 c)
 * доводит scrollTop по живой геометрии цели и гаснет. Читатель, взявший
 * прокрутку (колесо, тач, нажатие в ленте, клавиши прокрутки), прерывает
 * перелёт и коррекцию немедленно (`scroll-owner.ts`).
 *
 * Плавный режим (#845) — та же логика, но сразу: собственная анимация с
 * пересчётом цели КАЖДЫЙ кадр (easeOutCubic). Нативная `behavior:'smooth'`
 * целится один раз по оценочной геометрии и промахивается — к концу
 * навигации лента должна быть уже отрисована и стоять точно на цели.
 *
 * Окно ленты (#1134): в DOM только блоки у экрана, поэтому цель далёкого
 * перелёта может быть не смонтирована. Пока строки нет, ведёт `flight` —
 * scrollTop по таблице окна, — а `afterScroll` каждый кадр переставляет окно
 * к экрану (иначе на быстром перелёте мелькает распоркой). Строка
 * смонтировалась — живая геометрия берёт своё. Без `flight` перелёт к
 * несмонтированной строке замирает там, где едет. Этап по таблице кончился,
 * а строки нет — окно дотягивается до блока цели (`mount`), и остаток
 * проходится новым этапом по живой строке.
 */
export function scrollMessageIntoView(
  el: HTMLElement | (() => HTMLElement | null),
  container: HTMLElement,
  options: ScrollIntoViewOptions,
): void {
  // Резолвер, а не узел: во время анимации React может пересоздать строку
  // (рефеч/прочтения), захваченный DOM-узел «отсыхает» (rect → 0) и цель
  // уезжает в начало. Перезапрос каждый кадр держит цель живой (#845).
  // Цель исчезла совсем (плашку сняло прочтение) — ЗАМИРАЕМ там, где едем:
  // продолжать кривую нельзя, «нулевая» цель вернула бы ленту к startTop.
  const live = (): number | null => {
    const node = resolveTarget(el);
    return node ? scrollTopFor(node, container, options) : null;
  };
  if (options.behavior === 'smooth') {
    const flight = options.flight;
    smoothScrollTop(container, flight ? () => live() ?? flight() : live, {
      afterScroll: options.afterScroll,
      approach: flight
        ? { live: () => live() !== null, mount: options.mount ?? (() => undefined) }
        : undefined,
      onDone: flight
        ? () => {
            options.onDone?.(); // дошли: вспышка у цели сразу, не после доводки
            settleByGeometry(el, container, options);
          }
        : options.onDone,
    });
    return;
  }
  releaseScrollOwner(container);
  container.scrollTo({ top: scrollTopFor(el, container, options), behavior: 'auto' });
  options.afterScroll?.();
  settleByGeometry(el, container, options);
}
