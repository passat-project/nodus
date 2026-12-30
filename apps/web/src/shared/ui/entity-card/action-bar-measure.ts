import { actionBarRow } from './action-bar-signature.js';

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

/** Возвращает сумму горизонтальных отступов контейнера и вложенного flex-ряда бара. */
function measureBarPaddingAndGap(containerEl: HTMLElement): {
  rowEl: HTMLElement;
  padding: number;
  gap: number;
} {
  const containerStyle = getComputedStyle(containerEl);
  const padLeft = Number.parseFloat(containerStyle.paddingLeft) || 0;
  const padRight = Number.parseFloat(containerStyle.paddingRight) || 0;

  const rowEl = actionBarRow(containerEl);
  const rowStyle = rowEl === containerEl ? containerStyle : getComputedStyle(rowEl);
  const gap = Number.parseFloat(rowStyle.columnGap) || 0;
  const rowPadLeft = rowEl === containerEl ? 0 : Number.parseFloat(rowStyle.paddingLeft) || 0;
  const rowPadRight = rowEl === containerEl ? 0 : Number.parseFloat(rowStyle.paddingRight) || 0;

  return { rowEl, padding: padLeft + padRight + rowPadLeft + rowPadRight, gap };
}

/**
 * Измеряет минимальную ширину левой панели (включая внутренние отступы бара),
 * необходимую для того, чтобы все видимые кнопки нижнего бара и таймер
 * поместились в одну строку без обрезки.
 */
export function measureActionBarWidth(containerEl: HTMLElement): number {
  const { rowEl, padding, gap } = measureBarPaddingAndGap(containerEl);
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
  return Math.ceil(padding + itemsWidth + totalGaps + 8);
}

/**
 * Минимальная ширина левой панели, при которой primary-кнопка (#1539)
 * помещается целиком: её полная ширина + горизонтальные отступы бара + запас 8 px.
 * Primary не усекается (`shrink-0`, без truncate), поэтому offsetWidth — натуральная.
 */
export function measurePrimaryActionMinWidth(containerEl: HTMLElement): number {
  const primary = containerEl.querySelector<HTMLElement>('[data-action-primary]');
  if (!primary) return 0;
  const { padding } = measureBarPaddingAndGap(containerEl);
  const width = primary.offsetWidth || primary.getBoundingClientRect().width;
  if (width <= 0) return 0;
  return Math.ceil(padding + width + 8);
}

/**
 * Минимальная ширина левой панели для компактного режима бара (#2067):
 * полная ширина primary-кнопки + компактные размеры вторичных слотов (`w-9` квадрат
 * иконки + стрелка `w-7` у split-группы) и таймера (`w-9` в покое или `w-9 + w-8`
 * при запущенном/на паузе таймере) + отступы, зазоры и запас 8 px.
 * Инвариантна к текущему состоянию `compact`, чтобы пол `minWidth` не скакал при drag.
 */
export function measureCompactBarMinWidth(containerEl: HTMLElement): number {
  const { rowEl, padding, gap } = measureBarPaddingAndGap(containerEl);
  const children = Array.from(rowEl.children).filter(
    (child): child is HTMLElement =>
      child instanceof HTMLElement &&
      !child.hasAttribute('data-bar-spacer') &&
      getComputedStyle(child).display !== 'none',
  );
  // Вычисляем наличие маркированных слотов ДО цикла, чтобы ведущие элементы
  // (бейдж закрытого статуса, чип прогресса нажатий) учитывались независимо от порядка в DOM (#2067).
  const hasMarkedSlots = children.some(
    (child) =>
      child.getAttribute('data-bar-slot') === 'primary' ||
      child.getAttribute('data-bar-slot') === 'secondary' ||
      child.hasAttribute('data-action-timer'),
  );
  let itemsWidth = 0;
  let visibleCount = 0;

  for (const child of children) {
    const isPrimary =
      child.hasAttribute('data-action-primary') ||
      child.getAttribute('data-bar-slot') === 'primary' ||
      child.querySelector('[data-action-primary]') !== null;

    if (isPrimary) {
      const w = naturalElementWidth(child);
      if (w > 0) {
        itemsWidth += w;
        visibleCount += 1;
      }
      continue;
    }

    const isSecondarySlot = child.getAttribute('data-bar-slot') === 'secondary';
    const isTimer = child.hasAttribute('data-action-timer');

    if (isSecondarySlot || isTimer) {
      const h = child.offsetHeight || child.getBoundingClientRect().height || 36;
      if (isTimer) {
        const buttons = Array.from(child.querySelectorAll<HTMLElement>('button')).filter(
          (b) => getComputedStyle(b).display !== 'none',
        );
        // В compact: основная кнопка `w-9` (= `h`), кнопка стопа `w-8` (= `h * 8/9`).
        const stopW = buttons.length > 1 ? Math.ceil((h * 8) / 9) : 0;
        itemsWidth += h + stopW;
        visibleCount += 1;
        continue;
      }
      // Вторичный слот: одиночная кнопка `w-9` (= `h`), split-группа = `h` + стрелка `w-7`.
      const isSplit = child.getAttribute('role') === 'group';
      const trigger = isSplit ? child.lastElementChild : null;
      const triggerW =
        trigger instanceof HTMLElement
          ? trigger.offsetWidth || trigger.getBoundingClientRect().width || Math.ceil((h * 7) / 9)
          : 0;
      itemsWidth += h + triggerW;
      visibleCount += 1;
      continue;
    }

    // Прочие элементы (бейдж закрытого статуса, чип прогресса нажатий) учитываем
    // только в реальном маркированном баре, сохраняя обратную совместимость тестов.
    if (hasMarkedSlots) {
      const w = child.offsetWidth || child.getBoundingClientRect().width;
      if (w > 0) {
        itemsWidth += w;
        visibleCount += 1;
      }
    }
  }

  if (visibleCount === 0) return 0;
  const totalGaps = gap * Math.max(0, visibleCount - 1);
  return Math.ceil(padding + itemsWidth + totalGaps + 8);
}

/**
 * Минимальная базовая авто-ширина левой панели (`CardDataColumn` + `FieldRow`),
 * при которой атрибуты отображаются в одну строку «название слева — значение справа»
 * без переноса значения под метку (#2067):
 * `11rem` (метка `w-44`) + `0.75rem` (`gap-3`) + `10rem` (`min-w-[10rem]`)
 * + `3rem` (`md:p-6`) + `4rem` (`pl-16` при наличии кнопки ветки) + `0.75rem`
 * (запас под вертикальный скроллбар и `border-r`).
 */
export function inlineFieldsMinWidth(hasGutter: boolean): number {
  const rootRem =
    typeof document !== 'undefined' && typeof getComputedStyle === 'function'
      ? Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
      : 16;
  const totalRem = hasGutter ? 29.5 : 25.5;
  return Math.ceil(totalRem * rootRem);
}
