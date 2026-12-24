/**
 * Хозяин программной прокрутки контейнера ленты — перелёт и доводка
 * `scroll-motion.ts`.
 *
 * - **Один писатель на контейнер.** Новый прыжок останавливает прежний перелёт
 *   и его доводку: два писателя одного `scrollTop` дают кадр-вспышку на старой
 *   цели (первая анимация в конце снапится к ней поверх второй), а пережившая
 *   доводка уводила ленту с новой цели на старую. Контейнеры независимы: лента
 *   и окно трэда летят одновременно (открытие трэда по ссылке на ответ).
 * - **Читатель забрал прокрутку — уступаем немедленно**: колесо, тач, любое
 *   нажатие указателя в ленте (строка, выделение рамкой, бегунок и полоса — их
 *   события приходят в сам контейнер) и клавиши прокрутки — тот же набор, каким
 *   примитив MessageScroller узнаёт намерение читателя. Одних колеса и тача
 *   мало: доводка (~0,5 с) возвращала ленту к цели поверх бегунка и клавиш —
 *   «залипание» именно там, где читатель уже рулит сам.
 */

/** Клавиши, которыми браузер прокручивает ленту с клавиатуры. */
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

/** Идущая анимация/доводка контейнера (нет записи — прокрутку никто не ведёт). */
const owners = new WeakMap<HTMLElement, () => void>();
/** Активный 60-fps перелёт (без пассивной доводки `settleByGeometry`). */
const animating = new WeakSet<HTMLElement>();
/** Время (performance.now), до которого подавлен `pinBottom` при плавном раскрытии блока. */
const pinSuppressedUntil = new WeakMap<HTMLElement, number>();

/** Программный 60-fps перелёт сейчас активно движет `scrollTop` контейнера:
 *  окно ленты и память места не дёргают перестановку DOM и запись места на
 *  каждом кадре перелёта (после посадки на фазе доводки окно уже свободно). */
export function isScrollAnimating(container: HTMLElement): boolean {
  return animating.has(container);
}

/** Прокруткой контейнера сейчас владеет программный перелёт или живая доводка
 *  `settleByGeometry` (#1611): их события `scroll` не считаются ручной прокруткой
 *  читателя, но при первом жесте (`wheel`/`touch`/`pointer`/`keydown`) владение снимается. */
export function isScrollOwned(container: HTMLElement): boolean {
  return owners.has(container);
}

/**
 * Временно подавляет автоприлипание `pinBottom` в `useFeedWindow` на время
 * плавной анимации раскрытия/сворачивания внутри пузыря (#1241), чтобы два
 * движка не боролись за `scrollTop`.
 */
export function suppressFeedPinBottom(container: HTMLElement, durationMs: number): void {
  const until = performance.now() + Math.max(0, durationMs);
  const current = pinSuppressedUntil.get(container) ?? 0;
  if (until > current) pinSuppressedUntil.set(container, until);
}

/** Проверяет, подавлено ли сейчас автоприлипание `pinBottom` на контейнере. */
export function isFeedPinSuppressed(container: HTMLElement): boolean {
  const until = pinSuppressedUntil.get(container);
  if (until === undefined) return false;
  if (performance.now() < until) return true;
  pinSuppressedUntil.delete(container);
  return false;
}

/** Досрочно снимает подавление `pinBottom` после завершения подъёма ленты (#1844). */
export function clearFeedPinSuppression(container: HTMLElement): void {
  pinSuppressedUntil.delete(container);
}

/** Остановить идущий перелёт/доводку контейнера — зовёт новый прыжок. */
export function releaseScrollOwner(container: HTMLElement): void {
  const stop = owners.get(container);
  owners.delete(container);
  animating.delete(container);
  stop?.();
}

/**
 * Объявить `stop` (идемпотентный) хозяином прокрутки контейнера и подписаться
 * на знаки читателя; возвращает снятие подписок. Флаг `isAnimating` отмечает
 * фазу активного перелёта (`smoothScrollTop`), на время которой окно ленты не
 * переставляет блоки DOM.
 */
export function bindScrollOwner(
  container: HTMLElement,
  stop: () => void,
  isAnimating = false,
): () => void {
  const onKey = (event: KeyboardEvent): void => {
    if (SCROLL_KEYS.has(event.key)) stop();
  };
  container.addEventListener('wheel', stop, { passive: true });
  container.addEventListener('touchstart', stop, { passive: true });
  container.addEventListener('pointerdown', stop, { passive: true });
  container.addEventListener('keydown', onKey);
  owners.set(container, stop);
  if (isAnimating) animating.add(container);
  else animating.delete(container);
  return () => {
    if (owners.get(container) === stop) {
      owners.delete(container);
      animating.delete(container);
    }
    container.removeEventListener('wheel', stop);
    container.removeEventListener('touchstart', stop);
    container.removeEventListener('pointerdown', stop);
    container.removeEventListener('keydown', onKey);
  };
}
