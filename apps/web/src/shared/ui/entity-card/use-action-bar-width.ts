import { useCallback, useLayoutEffect, useState } from 'react';

import { CARD_TAB_WIDTH } from './card-tabs-width.js';

/**
 * Вычисляет естественную (несжатую) ширину одного элемента бара с учётом
 * обрезанных текстовых подписей (`.truncate`), у которых `scrollWidth > clientWidth`.
 */
function naturalElementWidth(el: HTMLElement): number {
  const style = getComputedStyle(el);
  if (style.display === 'none') return 0;

  // Используем layout-ширину (`offsetWidth`), а не `getBoundingClientRect().width`:
  // во время FLIP-раскрытия карточки предок масштабирован через `transform: scale`,
  // и rect давал уменьшенную ширину. Fallback на rect — для jsdom, где offsetWidth = 0.
  let width = el.offsetWidth || el.getBoundingClientRect().width;
  if (width <= 0) return 0;

  // Если кнопка сжата родителем, её внутренняя подпись с классом `.truncate`
  // усечена (`scrollWidth > clientWidth`). Добавляем ровно недостающую ширину,
  // но не превышаем `max-width`, чтобы сверхдлинные названия не раздували панель.
  const truncated = el.querySelectorAll<HTMLElement>('.truncate');
  for (const node of truncated) {
    if (getComputedStyle(node).display === 'none') continue;
    if (node.scrollWidth > node.clientWidth) {
      const maxW = Number.parseFloat(getComputedStyle(node).maxWidth);
      const targetW = Number.isFinite(maxW) ? Math.min(node.scrollWidth, maxW) : node.scrollWidth;
      width += Math.max(0, targetW - node.clientWidth);
    }
  }
  return width;
}

/**
 * Измеряет минимальную ширину левой панели (включая внутренние отступы бара),
 * необходимую для того, чтобы все видимые кнопки нижнего бара и таймер
 * поместились в одну строку без обрезки.
 */
export function measureActionBarWidth(containerEl: HTMLElement): number {
  const containerStyle = getComputedStyle(containerEl);
  const padLeft = Number.parseFloat(containerStyle.paddingLeft) || 0;
  const padRight = Number.parseFloat(containerStyle.paddingRight) || 0;

  // Если внутри контейнера лежит один flex-ряд (как в `TaskActionBar` и `LetterActionBar`),
  // измеряем его детей и его `columnGap`; иначе (как в `CounterpartyBottomBar`) —
  // дети лежат напрямую в контейнере.
  const firstChild = containerEl.firstElementChild as HTMLElement | null;
  const isWrappedRow =
    firstChild !== null &&
    containerEl.children.length === 1 &&
    getComputedStyle(firstChild).display.includes('flex') &&
    !firstChild.hasAttribute('data-bar-item');

  const rowEl = isWrappedRow ? firstChild : containerEl;
  const rowStyle = rowEl === containerEl ? containerStyle : getComputedStyle(rowEl);
  const gap = Number.parseFloat(rowStyle.columnGap) || 0;
  const rowPadLeft = rowEl === containerEl ? 0 : Number.parseFloat(rowStyle.paddingLeft) || 0;
  const rowPadRight = rowEl === containerEl ? 0 : Number.parseFloat(rowStyle.paddingRight) || 0;

  let itemsWidth = 0;
  let visibleCount = 0;

  for (const child of Array.from(rowEl.children)) {
    if (!(child instanceof HTMLElement)) continue;
    // Пропускаем гибкий спейсер (`ml-auto`), который лишь занимает свободный воздух.
    if (child.hasAttribute('data-bar-spacer')) continue;
    const w = naturalElementWidth(child);
    if (w <= 0) continue;
    itemsWidth += w;
    visibleCount += 1;
  }

  if (visibleCount === 0) return 0;

  const totalGaps = gap * Math.max(0, visibleCount - 1);
  // Запас (8 px) компенсирует border-r (1 px) левой панели, субпиксельное
  // округление целых clientWidth/scrollWidth и исключает появление троеточия.
  return Math.ceil(padLeft + padRight + rowPadLeft + rowPadRight + itemsWidth + totalGaps + 8);
}

/**
 * Реактивно отслеживает требуемую ширину левой панели под все кнопки нижнего бара.
 * Возвращает callback `ref` (корректно срабатывает даже после скелетона, когда
 * DOM-узел появляется не на первом рендере) и `requiredWidth`.
 */
export function useActionBarWidth(enabled: boolean): {
  ref: (node: HTMLElement | null) => void;
  requiredWidth: number | undefined;
} {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [requiredWidth, setRequiredWidth] = useState<number | undefined>(undefined);

  const ref = useCallback((node: HTMLElement | null) => {
    setEl(node);
  }, []);

  useLayoutEffect(() => {
    if (!enabled || !el) {
      setRequiredWidth(undefined);
      return;
    }

    /** Пересчитывает требуемую ширину и обновляет состояние только при изменении. */
    const update = () => {
      const next = measureActionBarWidth(el);
      const normalized = next > 0 ? next : undefined;
      setRequiredWidth((prev) => (prev === normalized ? prev : normalized));
    };

    update();

    const resizeObserver =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    resizeObserver?.observe(el);
    if (el.firstElementChild) resizeObserver?.observe(el.firstElementChild);

    // Отслеживаем появление/исчезновение кнопок (например, после загрузки
    // переходов маршрута или переключения состояния таймера).
    const mutationObserver =
      typeof MutationObserver !== 'undefined' ? new MutationObserver(update) : null;
    mutationObserver?.observe(el, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['class', 'style'],
    });

    return () => {
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
    };
  }, [el, enabled]);

  return { ref, requiredWidth };
}

/**
 * Вычисляет `dataPref` и `dataMin` для `solveCardWidths`:
 * - если пользователь уже задал ширину вручную (`userWidth !== undefined`),
 *   используются его предпочтение и базовый минимум `CARD_TAB_WIDTH.dataMin`;
 * - иначе левая панель защищается от сжатия на величину `requiredActionW`,
 *   но не забирает у чата его минимум (`CARD_TAB_WIDTH.chatMin`).
 */
export function resolveAutoDataWidths({
  requiredActionW,
  rowWidth,
  userWidth,
}: {
  requiredActionW: number | undefined;
  rowWidth: number;
  userWidth: number | undefined;
}): { dataPref: number; dataMin: number } {
  if (userWidth !== undefined) {
    return { dataPref: userWidth, dataMin: CARD_TAB_WIDTH.dataMin };
  }
  const autoDataW = requiredActionW
    ? Math.max(CARD_TAB_WIDTH.dataPref, requiredActionW)
    : CARD_TAB_WIDTH.dataPref;
  const dataMin =
    rowWidth > 0
      ? Math.min(autoDataW, Math.max(CARD_TAB_WIDTH.dataMin, rowWidth - CARD_TAB_WIDTH.chatMin))
      : autoDataW;
  return { dataPref: autoDataW, dataMin };
}
