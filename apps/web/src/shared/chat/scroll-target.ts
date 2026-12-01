/**
 * Решение «видно/не видно» для прыжка к сообщению (вердикт владельца
 * 25.09, п.1: переход по цитатам/закрепам НЕ отрывает низ ленты):
 * - цель ПОЛНОСТЬЮ видна в контейнере прокрутки → только вспышка-подсветка,
 *   скролла НЕТ (ноль движения при клике по видимой цитате);
 * - цель не видна (или видна частично) → плавный скролл ВНУТРИ контейнера
 *   ленты с выравниванием по центру, ЗАЖАТЫЙ диапазоном [0, maxScroll]:
 *   центр никогда не требует прокрутки за пределы контента, поэтому низ
 *   ленты остаётся прижат к низу области — «дыры» снизу и пустых зон нет.
 *
 * Почему не scrollIntoView и не scrollToMessage примитива MessageScroller:
 * нативный scrollIntoView скроллит ВСЕ прокручиваемые предки (лента может
 * уехать вместе со страницей), а примитив при align:'center' ДОРАЩИВАЕТ
 * спейсер снизу, чтобы дотянуться до центра — именно так возникала «дыра».
 *
 * Строение прыжка: цель и её геометрия — этот файл; анимация перелёта и
 * доводка — `scroll-motion.ts`; хозяин прокрутки — `scroll-owner.ts`;
 * публичная точка для ленты — `scroll-jump.ts`.
 */

export type RevealOutcome = 'visible' | 'scrolled';

export interface ScrollIntoViewOptions {
  align: 'start' | 'center';
  margin?: number;
  behavior?: ScrollBehavior;
  /**
   * Цель перелёта, когда строки нет в DOM (окно ленты, #1134): scrollTop по
   * таблице окна — окно следует за экраном. Без него перелёт к неотрисованной
   * строке замирает на полпути. null — цели в ленте нет.
   */
  flight?: () => number | null;
  /**
   * Дотянуть окно ленты до блока цели, не трогая прокрутку (`FeedWindowApi.
   * mountAround`). Вызывается, когда этап перелёта по таблице кончился, а
   * строки цели в DOM всё нет: таблица оценочная, в пути окно измеряло блоки,
   * и цель «уплыла». Смонтированная строка ведёт остаток перелёта.
   */
  mount?: () => void;
  /** Программный скролл сменён: окно ленты переставляется к экрану тем же
   *  кадром — на быстром перелёте событие прокрутки опаздывает на кадр. */
  afterScroll?: () => void;
  /** Навигация дошла до цели (не прервана читателем — `scroll-owner.ts`). */
  onDone?: () => void;
}

/** Допуск на субпиксельные расхождения getBoundingClientRect. */
const EPSILON = 1;

/** Цель полностью в области прокрутки (без обрезки сверху/снизу). */
export function isMessageFullyVisible(el: HTMLElement, container: HTMLElement): boolean {
  const c = container.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  return r.top >= c.top - EPSILON && r.bottom <= c.bottom + EPSILON;
}

/** Узел цели по резолверу (null — цель исчезла из ленты). Узел вне документа
 *  (React пересоздал строку, окно ленты её размонтировало) — тоже null: его
 *  rect нулевой, а доводка по нулевому rect тянула бы ленту к началу. */
export function resolveTarget(el: HTMLElement | (() => HTMLElement | null)): HTMLElement | null {
  const node = typeof el === 'function' ? el() : el;
  return node?.isConnected ? node : null;
}

/** Целевой scrollTop для выравнивания цели с клампом [0, maxScroll]
 *  (чистая функция — юнит-тест; и плавная анимация, и авто-режим считают ей). */
export function scrollTopFor(
  el: HTMLElement | (() => HTMLElement | null),
  container: HTMLElement,
  options: Pick<ScrollIntoViewOptions, 'align' | 'margin'>,
): number {
  const node = resolveTarget(el);
  if (!node) return container.scrollTop;
  const c = container.getBoundingClientRect();
  const r = node.getBoundingClientRect();
  const targetTop = r.top - c.top + container.scrollTop;
  const desired =
    options.align === 'start'
      ? targetTop - (options.margin ?? 0)
      : targetTop - (container.clientHeight - r.height) / 2;
  const max = Math.max(0, container.scrollHeight - container.clientHeight);
  return Math.min(Math.max(desired, 0), max);
}
