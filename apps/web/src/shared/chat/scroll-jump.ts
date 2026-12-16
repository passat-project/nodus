/**
 * Прыжок к сообщению и в конец ленты — публичная точка для хозяев ленты
 * (стрелка «вниз», цитата, закреп, поиск, якорь непрочитанных, своя отправка).
 *
 * Модель Telegram (`fastJumpToMessage` / `fastJumpToEnd`):
 * - цель уже видна целиком → ноль скролла, только вспышка (`skipIfVisible`);
 * - цель близко (`<= maxDistance`) → один плавный 60-fps перелёт (240–420 мс);
 * - цель далеко (`> maxDistance` или вне окна DOM) → ОДИН раз синхронно
 *   монтируем окно вокруг цели (или хвоста) с запасом `maxDistance + 500 px`,
 *   ставим пред-прыжок за `maxDistance` со стороны подлёта, и одним непрерывным
 *   бархатным движением (`easeOutCubic`, 0 пересборок DOM в полёте!) доезжаем
 *   точно до живой строки цели. Никаких «трёх этапов» и никакой телепортации.
 */

import { rowIn } from './feed-window-geometry.js';
import type { FeedWindowApi } from './feed-window-types.js';
import {
  FAST_JUMP_OVERSCAN_BUFFER_PX,
  fastJumpDistance,
  settleByGeometry,
  smoothScrollTop,
} from './scroll-motion.js';
import { releaseScrollOwner } from './scroll-owner.js';
import {
  isMessageFullyVisible,
  resolveTarget,
  scrollTopFor,
  type RevealOutcome,
  type ScrollIntoViewOptions,
} from './scroll-target.js';

export { fastJumpDistance, smoothDurationFor } from './scroll-motion.js';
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

/**
 * Плавный или мгновенный перелёт в самый конец ленты (стрелка «вниз» без
 * непрочитанных, своя отправка из глубины истории). На дальних дистанциях
 * монтирует хвост ОДИН раз через `revealTail` (без `flushSync`, безопасно из
 * эффектов и кликов), ставит пред-прыжок на `maxDistance` и едет в чистых
 * 60 fps без пересборки окна на кадрах.
 */
export function fastJumpToEnd(
  container: HTMLElement,
  feedWindow?: FeedWindowApi | null,
  behavior: ScrollBehavior = 'smooth',
): void {
  const liveMax = (): number => Math.max(0, container.scrollHeight - container.clientHeight);
  if (behavior === 'auto') {
    releaseScrollOwner(container);
    if (feedWindow && !feedWindow.isTailMounted()) {
      // Хвост вне окна: монтируем его со штатным запасом; `onReady` бежит в
      // `useLayoutEffect` хозяина окна (который сам делает `sync(true)` и
      // `settle()` после `onReady`), поэтому `afterScroll()` здесь НЕ зовём.
      feedWindow.revealTail(() => {
        container.scrollTop = liveMax();
      });
      return;
    }
    container.scrollTop = liveMax();
    feedWindow?.afterScroll();
    return;
  }

  const maxDistance = fastJumpDistance(container);
  const startSmooth = (): void => {
    const goal = liveMax();
    // Уже у самого дна (#1525): не запускаем холостую 240-мс анимацию `smoothScrollTop`
    // (она отключала бы `pinBottom` на четверть секунды и вызывала повторный рывок).
    if (Math.abs(goal - container.scrollTop) <= 1) {
      container.scrollTop = goal;
      feedWindow?.afterScroll();
      return;
    }
    if (goal - container.scrollTop > maxDistance) {
      container.scrollTop = Math.max(0, goal - maxDistance);
    }
    smoothScrollTop(container, liveMax, {
      afterScroll: feedWindow?.afterScroll,
    });
  };

  if (feedWindow) {
    const approxMax = liveMax();
    if (!feedWindow.isTailMounted() || approxMax - container.scrollTop > maxDistance) {
      releaseScrollOwner(container);
      feedWindow.revealTail(startSmooth, maxDistance + FAST_JUMP_OVERSCAN_BUFFER_PX);
      return;
    }
  }
  startSmooth();
}

/** Плавный скролл в конец ленты (стрелка без плашки: всё прочитано или
 *  лента без границы). */
export function scrollToEndSmooth(container: HTMLElement, feedWindow?: FeedWindowApi | null): void {
  fastJumpToEnd(container, feedWindow, 'smooth');
}

export interface FastJumpOptions {
  align: 'start' | 'center';
  /** Отступ от верхнего края при `align: 'start'` — число либо вычисление по
   *  найденному DOM-узлу (плашка `[data-divider-for]` — 8 px, строка — 48 px). */
  margin?: number | ((row: HTMLElement) => number);
  /** Не крутить, если цель уже полностью видна в контейнере (вердикт 25.09). */
  skipIfVisible?: boolean;
  /** Переопределение поиска целевого DOM-узла (например, клетка плашки
   *  `[data-divider-for]` вместо самой строки первого непрочитанного). */
  findRow?: () => HTMLElement | null;
  /** Перелёт успешно дошёл до цели (или цель уже была видна). */
  onDone?: () => void;
}

function resolveMargin(
  margin: FastJumpOptions['margin'],
  row: HTMLElement | null,
): number | undefined {
  if (typeof margin === 'function') return row ? margin(row) : undefined;
  return margin;
}

/**
 * Порог видимой стрелки «вниз» примитива `MessageScroller` (8 px) и верхняя граница
 * «слепой зоны» нижнего чипа «Просмотрено» (48 px): если цель находится в конце ленты
 * и штатное выравнивание ведёт прямо к дну, но дно недокручено на `9..48 px` (чип
 * «Просмотрено» скрыт за сгибом и стрелка горит), `skipIfVisible` не отменяет докрутку (#1611).
 */
const BOTTOM_TAIL_GAP_MIN_PX = 8;
const BOTTOM_TAIL_GAP_MAX_PX = 48;

/**
 * Плавный Telegram-прыжок к сообщению на любое расстояние (хоть через 100 000 px):
 * 1. Если цель в DOM и уже видна (`skipIfVisible`) — 0 скролла, только `onDone`
 *    (исключение #1611: цель у самого конца ленты при обрезанном нижнем хвосте
 *    `gap ∈ (8, 48]` с горящей стрелкой «вниз» — докручивается до дна).
 * 2. Если цель далеко (`> maxDistance`) или вне окна DOM — один раз без
 *    `flushSync` (через `feedWindow.reveal(..., overscanPx)`) монтирует окно
 *    вокруг цели с запасом на всю трассу подлёта (`maxDistance + экран + 500 px`),
 *    в `useLayoutEffect` хозяина до отрисовки ставит пред-прыжок на `maxDistance`
 *    со стороны подлёта и одним 60-fps движением (0 пересборок DOM!) доезжает
 *    точно до живой строки цели.
 * Возвращает `false`, если сообщения нет ни в DOM, ни в ленте (нужен бэкфилл).
 */
export function fastJumpToMessage(
  container: HTMLElement,
  messageId: string,
  feedWindow: FeedWindowApi | null | undefined,
  options: FastJumpOptions,
): boolean {
  const rowOf = (): HTMLElement | null => options.findRow?.() ?? rowIn(container, messageId);
  const goalFor = (node: HTMLElement): number =>
    scrollTopFor(node, container, {
      align: options.align,
      margin: resolveMargin(options.margin, node),
    });
  const existing = rowOf();
  if (existing && options.skipIfVisible && isMessageFullyVisible(existing, container)) {
    const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
    const gapToBottom = maxScroll - container.scrollTop;
    const clippedBottomTail =
      gapToBottom > BOTTOM_TAIL_GAP_MIN_PX &&
      gapToBottom <= BOTTOM_TAIL_GAP_MAX_PX &&
      goalFor(existing) >= maxScroll - 1;
    if (!clippedBottomTail) {
      options.onDone?.();
      return true;
    }
  }

  const startSmooth = (): void => {
    smoothScrollTop(
      container,
      () => {
        const node = rowOf();
        return node ? goalFor(node) : null;
      },
      {
        afterScroll: feedWindow?.afterScroll,
        onDone: () => {
          options.onDone?.();
          const settledNode = rowOf();
          settleByGeometry(rowOf, container, {
            align: options.align,
            margin: resolveMargin(options.margin, settledNode),
            afterScroll: feedWindow?.afterScroll,
          });
        },
      },
    );
  };

  const maxDistance = fastJumpDistance(container);
  const prevTop = container.scrollTop;

  if (feedWindow) {
    const approx = existing
      ? goalFor(existing)
      : feedWindow.scrollTarget(messageId, {
          align: options.align,
          margin: typeof options.margin === 'number' ? options.margin : 48,
        });
    if (approx === null) return false;

    const far = !existing || Math.abs(approx - prevTop) > maxDistance;
    if (far) {
      // Запоминаем сторону, с которой летим (вверх к старому: -1, вниз к новому: +1).
      const dir = approx < prevTop ? -1 : 1;
      // Запас включает высоту экрана: в точке пред-прыжка край экрана уходит
      // дальше от цели на ~clientHeight, и вся трасса обязана быть в реальном DOM.
      const pad = maxDistance + (container.clientHeight || 0) + FAST_JUMP_OVERSCAN_BUFFER_PX;
      releaseScrollOwner(container);
      return feedWindow.reveal(
        messageId,
        (mountedRow) => {
          const node = rowOf() ?? mountedRow;
          const liveGoal = goalFor(node);
          if (Math.abs(liveGoal - container.scrollTop) > maxDistance) {
            const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
            container.scrollTop = Math.min(Math.max(liveGoal - dir * maxDistance, 0), maxScroll);
          }
          startSmooth();
        },
        pad,
      );
    }
  }

  if (!existing) return false;
  startSmooth();
  return true;
}

/**
 * Программный скролл к уже смонтированному сообщению ВНУТРИ контейнера с
 * клампом [0, maxScroll] (раунд 4). Используется для локальных скроллов,
 * когда цель в DOM (открытие на непрочитанном, видимая близость, тесты).
 */
export function scrollMessageIntoView(
  el: HTMLElement | (() => HTMLElement | null),
  container: HTMLElement,
  options: ScrollIntoViewOptions,
): void {
  const live = (): number | null => {
    const node = resolveTarget(el);
    return node ? scrollTopFor(node, container, options) : null;
  };
  if (options.behavior === 'smooth') {
    const flight = options.flight;
    smoothScrollTop(container, flight ? () => live() ?? flight() : live, {
      afterScroll: options.afterScroll,
      onDone: () => {
        options.onDone?.();
        settleByGeometry(el, container, options);
      },
    });
    return;
  }
  releaseScrollOwner(container);
  container.scrollTo({ top: scrollTopFor(el, container, options), behavior: 'auto' });
  options.afterScroll?.();
  options.onDone?.();
  settleByGeometry(el, container, options);
}
