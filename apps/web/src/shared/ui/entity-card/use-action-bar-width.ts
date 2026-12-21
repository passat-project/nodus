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
 * Минимальная ширина левой панели, при которой primary-кнопка (#1539)
 * помещается целиком: её полная ширина + горизонтальные отступы бара + запас 8 px.
 * Primary не усекается (`shrink-0`, без truncate), поэтому offsetWidth — натуральная.
 */
export function measurePrimaryActionMinWidth(containerEl: HTMLElement): number {
  const primary = containerEl.querySelector<HTMLElement>('[data-action-primary]');
  if (!primary) return 0;
  const containerStyle = getComputedStyle(containerEl);
  let padding =
    (Number.parseFloat(containerStyle.paddingLeft) || 0) +
    (Number.parseFloat(containerStyle.paddingRight) || 0);
  const firstChild = containerEl.firstElementChild as HTMLElement | null;
  if (
    firstChild !== null &&
    containerEl.children.length === 1 &&
    getComputedStyle(firstChild).display.includes('flex')
  ) {
    const rowStyle = getComputedStyle(firstChild);
    padding +=
      (Number.parseFloat(rowStyle.paddingLeft) || 0) +
      (Number.parseFloat(rowStyle.paddingRight) || 0);
  }
  const width = primary.offsetWidth || primary.getBoundingClientRect().width;
  if (width <= 0) return 0;
  return Math.ceil(padding + width + 8);
}

/**
 * Реактивно отслеживает требуемую ширину левой панели под все кнопки нижнего бара
 * и компактный режим (#1539). Возвращает callback `ref` (корректно срабатывает
 * даже после скелетона, когда DOM-узел появляется не на первом рендере), `requiredWidth`
 * (полная ширина с подписями), `compactWidth` (ширина с иконками) и `primaryMinWidth`.
 */
export function useActionBarWidth(enabled: boolean): {
  ref: (node: HTMLElement | null) => void;
  requiredWidth: number | undefined;
  primaryMinWidth: number | undefined;
  compactWidth: number | undefined;
  compact: boolean;
} {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [requiredWidth, setRequiredWidth] = useState<number | undefined>(undefined);
  const [primaryMinWidth, setPrimaryMinWidth] = useState<number | undefined>(undefined);
  const [compactWidth, setCompactWidth] = useState<number | undefined>(undefined);
  const [compact, setCompact] = useState(false);

  const ref = useCallback((node: HTMLElement | null) => {
    setEl(node);
  }, []);

  useLayoutEffect(() => {
    if (!enabled || !el) {
      setRequiredWidth(undefined);
      setPrimaryMinWidth(undefined);
      setCompactWidth(undefined);
      setCompact(false);
      return;
    }

    /** Пересчитывает ширины и обновляет состояние только при изменении. */
    const update = () => {
      const available = el.clientWidth || el.getBoundingClientRect().width;
      const rawPrimary = measurePrimaryActionMinWidth(el);
      const nextPrimary = rawPrimary > 0 ? rawPrimary : undefined;
      setPrimaryMinWidth((prev) => (prev === nextPrimary ? prev : nextPrimary));

      const measured = measureActionBarWidth(el);
      const normalized = measured > 0 ? measured : undefined;
      if (!compact) {
        setRequiredWidth((prev) => (prev === normalized ? prev : normalized));
        if (normalized && available > 0 && normalized > available + 1) {
          setCompact(true);
        }
        return;
      }
      setCompactWidth((prev) => (prev === normalized ? prev : normalized));
      if (requiredWidth && available > 0 && available >= requiredWidth) {
        setCompact(false);
      }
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
  }, [el, enabled, compact, requiredWidth]);

  return { ref, requiredWidth, primaryMinWidth, compactWidth, compact };
}

/**
 * Вычисляет `dataPref`, `dataMin` для `solveCardWidths` и `minWidth` для
 * ручного ресайза:
 * - пол под подписи: `CARD_TAB_WIDTH.dataMin`, при необходимости — ширина
 *   primary-кнопки и компактного бара (#1539), чтобы primary никогда не резалась;
 * - `minWidth` — всегда этот пол: до него панель можно сузить вручную, чтобы
 *   включился компактный режим (в авто-режиме `dataMin` для solver выше — он
 *   защищает панель от сжатия на величину `requiredActionW`, но не забирает у
 *   чата его минимум `CARD_TAB_WIDTH.chatMin`);
 * - если пользователь уже задал ширину вручную (`userWidth !== undefined`),
 *   его предпочтение сохраняется, но не ниже пола.
 */
export function resolveAutoDataWidths({
  requiredActionW,
  primaryMinWidth,
  compactWidth,
  rowWidth,
  userWidth,
}: {
  requiredActionW: number | undefined;
  primaryMinWidth?: number | undefined;
  compactWidth?: number | undefined;
  rowWidth: number;
  userWidth: number | undefined;
}): { dataPref: number; dataMin: number; minWidth: number } {
  const floor = Math.max(CARD_TAB_WIDTH.dataMin, primaryMinWidth ?? 0, compactWidth ?? 0);
  if (userWidth !== undefined) {
    return { dataPref: Math.max(floor, userWidth), dataMin: floor, minWidth: floor };
  }
  const autoDataW = requiredActionW
    ? Math.max(CARD_TAB_WIDTH.dataPref, requiredActionW, floor)
    : Math.max(CARD_TAB_WIDTH.dataPref, floor);
  const dataMin =
    rowWidth > 0
      ? Math.min(autoDataW, Math.max(floor, rowWidth - CARD_TAB_WIDTH.chatMin))
      : autoDataW;
  return { dataPref: autoDataW, dataMin, minWidth: floor };
}

/**
 * Единая связка для левой панели карточки (#1539): измерение бара, компактный
 * режим и расчёт `dataPref`/`dataMin` с полом под primary-кнопку (`minWidth`
 * для ручного ресайза).
 */
export function useCardActionBarWidth({
  enabled,
  rowWidth,
  userWidth,
}: {
  enabled: boolean;
  rowWidth: number;
  userWidth: number | undefined;
}) {
  const { ref, requiredWidth, primaryMinWidth, compactWidth, compact } = useActionBarWidth(enabled);
  const { dataPref, dataMin, minWidth } = resolveAutoDataWidths({
    requiredActionW: requiredWidth,
    primaryMinWidth,
    compactWidth,
    rowWidth,
    userWidth,
  });
  return { actionBarRef: ref, dataPref, dataMin, minWidth, compact };
}
