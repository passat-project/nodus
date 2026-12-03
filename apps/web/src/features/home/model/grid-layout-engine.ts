import type { DashboardWidgetKind } from '@nodus/contracts';

/** Прямоугольник виджета в координатах 12-колоночной сетки полотна (#1201). */
export interface GridRect {
  readonly i: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** Минимальные и максимальные габариты виджета в колонках и строках. */
export const GRID_COLS = 12;
export const GRID_MIN_W = 2;
export const GRID_MIN_H = 2;
export const GRID_MAX_H = 20;

/**
 * Возвращает безопасные минимальные габариты виджета по его типу (#1201):
 * - KPI и баннер поддерживают компактную высоту `h = 2` (108 px);
 * - графики, рейтинги и списки требуют минимум `h = 4`, чтобы контент не обрезался.
 */
export function getWidgetMinSize(kind: DashboardWidgetKind): { minW: number; minH: number } {
  if (kind === 'kpi') return { minW: 2, minH: 2 };
  if (kind === 'banner') return { minW: 3, minH: 2 };
  return { minW: 3, minH: 4 };
}

/** Ограничивает число интервалом `[min, max]`. */
function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Проверяет, пересекаются ли два прямоугольника в координатах сетки. */
export function rectsOverlap(a: GridRect, b: GridRect): boolean {
  if (a.i === b.i) return false;
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

/** Возвращает площадь пересечения двух прямоугольников в ячейках сетки. */
function overlapArea(a: GridRect, b: GridRect): number {
  const ox = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const oy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return ox * oy;
}

/** Проверяет, свободен ли прямоугольник `candidate` от пересечений со списком `others`. */
function fitsWithoutOverlap(
  candidate: GridRect,
  others: readonly GridRect[],
  cols: number,
): boolean {
  if (candidate.x < 0 || candidate.y < 0 || candidate.x + candidate.w > cols) {
    return false;
  }
  return others.every((item) => !rectsOverlap(candidate, item));
}

/** Сортирует прямоугольники сверху вниз, слева направо для стабильного уплотнения. */
function sortByTopLeft(items: readonly GridRect[]): GridRect[] {
  return [...items].sort((a, b) => a.y - b.y || a.x - b.x || a.i.localeCompare(b.i));
}

/**
 * Плотно прижимает виджеты вверх, не допуская пересечений.
 * Опциональный `pinnedId` фиксирует перетаскиваемый виджет на целевой координате.
 */
export function compactVertical(
  items: readonly GridRect[],
  pinnedId?: string,
  cols = GRID_COLS,
): GridRect[] {
  const placed: GridRect[] = [];
  const pinned = pinnedId ? items.find((item) => item.i === pinnedId) : undefined;
  if (pinned) {
    placed.push({
      ...pinned,
      x: clamp(pinned.x, 0, Math.max(0, cols - pinned.w)),
      y: Math.max(0, pinned.y),
    });
  }

  for (const item of sortByTopLeft(items)) {
    if (item.i === pinnedId) continue;
    const clampedX = clamp(item.x, 0, Math.max(0, cols - item.w));
    let y = 0;
    let candidate: GridRect = { ...item, x: clampedX, y };
    while (!fitsWithoutOverlap(candidate, placed, cols)) {
      const blocker = placed.find((other) => rectsOverlap(candidate, other));
      y = blocker ? blocker.y + blocker.h : y + 1;
      candidate = { ...item, x: clampedX, y };
    }
    placed.push(candidate);
  }

  const byId = new Map(placed.map((item) => [item.i, item]));
  return items.map((orig) => byId.get(orig.i) ?? orig);
}

/**
 * Меняет местами перетаскиваемую карточку `active` и целевую `hovered`
 * в одном горизонтальном ряду (чистый 1-к-1 SWAP индексов, не сдвигая порядок
 * промежуточных карточек!). Работает для карточек как одинаковой, так и разной ширины.
 */
function trySwapInRowByPointer(
  items: readonly GridRect[],
  active: GridRect,
  hovered: GridRect,
  pointerCol: number,
  cols: number,
): GridRect[] | null {
  if (hovered.y !== active.y) return null;

  // Порог входа (dead-zone 18%, максимум 0.75 колонки): обмен срабатывает сразу
  // при подведении курсора на карточку, но не дребезжит на границе.
  const entryMargin = Math.min(hovered.w * 0.18, 0.75);
  const movingRight = hovered.x > active.x;
  if (movingRight && pointerCol < hovered.x + entryMargin) {
    return null;
  }
  if (!movingRight && pointerCol > hovered.x + hovered.w - entryMargin) {
    return null;
  }

  // Сначала пробуем точный 1-к-1 обмен координатами (для равных карточек промежуточные
  // блоки вообще не сдвигаются ни на пиксель).
  const exactSwap = tryDirectSwap(items, active, active, hovered, cols);
  if (exactSwap) return exactSwap;

  // Если ширины в ряду разные (например, 8+4 или 4+3+5) — меняем местами ровно
  // `active` и `hovered` в массиве ряда и плотно раскладываем ряд слева направо.
  const rowItems = items.filter((item) => item.y === active.y).sort((a, b) => a.x - b.x);
  const totalWidth = rowItems.reduce((sum, item) => sum + item.w, 0);
  if (totalWidth > cols) return null;

  const activeIdx = rowItems.findIndex((item) => item.i === active.i);
  const hoveredIdx = rowItems.findIndex((item) => item.i === hovered.i);
  if (activeIdx === -1 || hoveredIdx === -1) return null;

  const nextRow = [...rowItems];
  nextRow[activeIdx] = hovered;
  nextRow[hoveredIdx] = active;

  const startX = Math.min(...rowItems.map((item) => item.x));
  const packedRow: GridRect[] = [];
  let cursorX = startX;
  for (const item of nextRow) {
    packedRow.push({ ...item, x: cursorX, y: active.y });
    cursorX += item.w;
  }
  if (cursorX > cols) return null;

  const rowIds = new Set(packedRow.map((item) => item.i));
  const outside = items.filter((item) => !rowIds.has(item.i));
  for (const item of packedRow) {
    if (!fitsWithoutOverlap(item, outside, cols)) return null;
  }

  const byId = new Map(packedRow.map((item) => [item.i, item]));
  return items.map((orig) => byId.get(orig.i) ?? orig);
}

/**
 * Пытается выполнить прямой 1-к-1 обмен местами (SWAP) между перетаскиваемым
 * виджетом `active` и целевым виджетом `target`.
 */
function tryDirectSwap(
  items: readonly GridRect[],
  active: GridRect,
  origin: GridRect,
  target: GridRect,
  cols: number,
): GridRect[] | null {
  const others = items.filter((item) => item.i !== active.i && item.i !== target.i);

  const swappedActive: GridRect = {
    ...active,
    x: clamp(target.x, 0, Math.max(0, cols - active.w)),
    y: target.y,
  };
  const swappedTarget: GridRect = {
    ...target,
    x: clamp(origin.x, 0, Math.max(0, cols - target.w)),
    y: origin.y,
  };

  if (
    !rectsOverlap(swappedActive, swappedTarget) &&
    fitsWithoutOverlap(swappedActive, others, cols) &&
    fitsWithoutOverlap(swappedTarget, others, cols)
  ) {
    return items.map((item) => {
      if (item.i === active.i) return swappedActive;
      if (item.i === target.i) return swappedTarget;
      return item;
    });
  }

  return null;
}

/**
 * Вычисляет новую раскладку сетки при перетаскивании виджета `activeId`
 * поверх фиксированного `originLayout` (канон Chrome Modern Web Guidance):
 * 1. Если курсор `(pointerCol, pointerRow)` попал на соседа в том же ряду —
 *    мгновенно переставляет карточки ряда (включая разные ширины `8+4` и `4+8`);
 * 2. Если курсор попал на виджет в другом ряду — пробует прямой SWAP, иначе мягко
 *    вставляет в эту строку со сдвигом вниз и уплотнением;
 * 3. Если курсор в пустом пространстве — переносит туда и уплотняет пустоты.
 */
export function moveItemWithSwap(
  originLayout: readonly GridRect[],
  activeId: string,
  origin: GridRect,
  rawTargetX: number,
  rawTargetY: number,
  cols = GRID_COLS,
  pointerCol?: number,
  pointerRow?: number,
): GridRect[] {
  const active = originLayout.find((item) => item.i === activeId);
  if (!active) return [...originLayout];

  // Если координаты курсора не переданы (например, из старых вызовов/тестов),
  // используем центр целевого прямоугольника.
  const pCol = pointerCol ?? rawTargetX + active.w / 2;
  const pRow = pointerRow ?? rawTargetY + active.h / 2;

  // 1. Проверяем, наведён ли курсор на другой виджет в исходной раскладке.
  const hovered = originLayout.find(
    (item) =>
      item.i !== activeId &&
      pCol >= item.x &&
      pCol <= item.x + item.w &&
      pRow >= item.y &&
      pRow <= item.y + item.h,
  );

  if (hovered) {
    // 1а. Чистый 1-к-1 SWAP внутри того же ряда (не сдвигая промежуточные карточки).
    const rowSwapped = trySwapInRowByPointer(originLayout, active, hovered, pCol, cols);
    if (rowSwapped) return rowSwapped;

    // Если курсор на соседе того же ряда, но ещё внутри dead-zone — не дёргаем раскладку.
    if (hovered.y === active.y) {
      return [...originLayout];
    }

    // 1б. Прямой SWAP с карточкой другого ряда.
    const swapped = tryDirectSwap(originLayout, active, origin, hovered, cols);
    if (swapped) return swapped;

    // 1в. Если размеры несовместимы для 1-к-1 swap — вставляем на строку `hovered.y`.
    const proposed: GridRect = {
      ...active,
      x: clamp(Math.round(rawTargetX), 0, Math.max(0, cols - active.w)),
      y: hovered.y,
    };
    const pushed = originLayout.map((item) => {
      if (item.i === activeId) return proposed;
      if (rectsOverlap(proposed, item)) return { ...item, y: proposed.y + proposed.h };
      return item;
    });
    return compactVertical(pushed, activeId, cols);
  }

  // 2. Если курсор всё ещё внутри исходного слота карточки — оставляем исходную раскладку.
  if (
    pCol >= origin.x &&
    pCol <= origin.x + origin.w &&
    pRow >= origin.y &&
    pRow <= origin.y + origin.h
  ) {
    return [...originLayout];
  }

  // 3. Курсор в свободном месте или за границей — позиционируем по координатам карточки.
  const x = clamp(Math.round(rawTargetX), 0, Math.max(0, cols - active.w));
  const y = Math.max(0, Math.round(rawTargetY));
  if (x === active.x && y === active.y) return [...originLayout];

  const proposed: GridRect = { ...active, x, y };
  const others = originLayout.filter((item) => item.i !== activeId);
  const collisions = others.filter((other) => rectsOverlap(proposed, other));

  if (collisions.length === 0) {
    const moved = originLayout.map((item) => (item.i === activeId ? proposed : item));
    return compactVertical(moved, activeId, cols);
  }

  const primaryTarget = [...collisions].sort(
    (a, b) => overlapArea(proposed, b) - overlapArea(proposed, a),
  )[0];
  if (primaryTarget) {
    const swapped = tryDirectSwap(originLayout, active, origin, primaryTarget, cols);
    if (swapped) return swapped;
  }

  const pushed = originLayout.map((item) => {
    if (item.i === activeId) return proposed;
    if (rectsOverlap(proposed, item)) return { ...item, y: proposed.y + proposed.h };
    return item;
  });
  return compactVertical(pushed, activeId, cols);
}

/**
 * Вычисляет новую раскладку сетки при изменении размеров виджета `activeId`:
 * ограничивает `w` и `h`, раздвигает пересекаемые виджеты вниз и уплотняет сетку.
 */
export function resizeItem(
  items: readonly GridRect[],
  activeId: string,
  rawW: number,
  rawH: number,
  cols = GRID_COLS,
  minW = GRID_MIN_W,
  minH = GRID_MIN_H,
): GridRect[] {
  const active = items.find((item) => item.i === activeId);
  if (!active) return [...items];

  const effMinW = Math.min(minW, Math.max(GRID_MIN_W, cols - active.x));
  const w = clamp(Math.round(rawW), effMinW, Math.max(effMinW, cols - active.x));
  const h = clamp(Math.round(rawH), minH, GRID_MAX_H);
  if (w === active.w && h === active.h) return [...items];

  const resized: GridRect = { ...active, w, h };
  const updated = items.map((item) => {
    if (item.i === activeId) return resized;
    if (rectsOverlap(resized, item)) return { ...item, y: resized.y + resized.h };
    return item;
  });
  return compactVertical(updated, activeId, cols);
}

/** Возвращает полную высоту сетки в строках (минимум 4 строки для пустого холста). */
export function computeGridRows(items: readonly GridRect[]): number {
  return Math.max(4, ...items.map((item) => item.y + item.h));
}
