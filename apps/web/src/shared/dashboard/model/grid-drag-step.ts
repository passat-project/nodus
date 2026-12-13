import {
  clamp,
  compactVertical,
  fitsWithoutOverlap,
  GRID_COLS,
  layoutsEqual,
  rectsOverlap,
  type GridRect,
} from './grid-layout-engine.js';

/** Порог Шмитт-триггера (в долях ячейки) для перехода на соседнюю целую колонку/строку. */
const SNAP_HYSTERESIS = 0.62;

/**
 * Округляет непрерывную координату `raw` в целую ячейку сетки с гистерезисом ±0.62:
 * исключает дребезг и многократные переключения, когда рука дрожит на границе между ячейками.
 */
export function snapCellWithHysteresis(
  raw: number,
  prevCell: number,
  min: number,
  max: number,
): number {
  const clamped = clamp(raw, min, max);
  if (clamped >= prevCell + SNAP_HYSTERESIS) return clamp(Math.round(clamped), min, max);
  if (clamped <= prevCell - SNAP_HYSTERESIS) return clamp(Math.round(clamped), min, max);
  return clamp(prevCell, min, max);
}

/** Возвращает горизонтальное перекрытие двух прямоугольников (в колонках). */
function overlapX(a: GridRect, b: GridRect): number {
  return Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
}

/** Возвращает вертикальное перекрытие двух прямоугольников (в строках). */
function overlapY(a: GridRect, b: GridRect): number {
  return Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
}

/** Возвращает площадь пересечения двух прямоугольников в ячейках сетки. */
function overlapArea(a: GridRect, b: GridRect): number {
  return overlapX(a, b) * overlapY(a, b);
}

/** Пытается выполнить прямой 1-к-1 обмен местами (SWAP) между `active` и `target`. */
function tryDirectSwap(
  items: readonly GridRect[],
  active: GridRect,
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
    x: clamp(active.x, 0, Math.max(0, cols - target.w)),
    y: active.y,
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
 * Переставляет `active` на слот `target` внутри одного горизонтального ряда:
 * в плотном ряду выполняется `splice-insert` (сдвигаются только карточки между `active` и `target`),
 * при наличии пустых колонок — прямой 1-к-1 swap.
 */
function tryReorderInRow(
  items: readonly GridRect[],
  active: GridRect,
  target: GridRect,
  cols: number,
): GridRect[] | null {
  const rowItems = items.filter((item) => item.y === active.y).sort((a, b) => a.x - b.x);
  const totalW = rowItems.reduce((sum, item) => sum + item.w, 0);
  if (totalW > cols) return null;

  const activeIdx = rowItems.findIndex((item) => item.i === active.i);
  const targetIdx = rowItems.findIndex((item) => item.i === target.i);
  if (activeIdx === -1 || targetIdx === -1 || activeIdx === targetIdx) return null;

  const minX = rowItems[0]!.x;
  const maxEnd = Math.max(...rowItems.map((item) => item.x + item.w));
  if (maxEnd - minX !== totalW) {
    return tryDirectSwap(items, active, target, cols);
  }

  const nextRow = [...rowItems];
  nextRow.splice(activeIdx, 1);
  nextRow.splice(targetIdx, 0, active);

  let cursorX = minX;
  const packedRow: GridRect[] = [];
  for (const item of nextRow) {
    packedRow.push({ ...item, x: cursorX, y: active.y });
    cursorX += item.w;
  }
  if (cursorX > cols) return null;

  const byId = new Map(packedRow.map((item) => [item.i, item]));
  const nextAll = items.map((orig) => byId.get(orig.i) ?? orig);
  const rowIds = new Set(packedRow.map((item) => item.i));
  const outside = items.filter((item) => !rowIds.has(item.i));
  if (packedRow.every((item) => fitsWithoutOverlap(item, outside, cols))) {
    return nextAll;
  }
  return compactVertical(nextAll, active.i, cols);
}

/**
 * Выполняет горизонтальный сдвиг `active` на `targetX` в пределах его текущего ряда `active.y`:
 * - если `(targetX, active.y)` свободен — сразу переезжает туда (скольжение в узких коридорах);
 * - если пересекает соседа в том же ряду по направлению `stepDirX` — переставляет через `splice-insert`.
 */
function tryMoveInSameRow(
  currentLayout: readonly GridRect[],
  active: GridRect,
  others: readonly GridRect[],
  targetX: number,
  stepDirX: number,
  cols: number,
): GridRect[] | null {
  if (targetX === active.x) return null;
  const rowProposed: GridRect = { ...active, x: targetX, y: active.y };
  if (fitsWithoutOverlap(rowProposed, others, cols)) {
    return currentLayout.map((item) => (item.i === active.i ? rowProposed : item));
  }
  const sameRow = others.filter((item) => item.y === active.y && rectsOverlap(rowProposed, item));
  if (sameRow.length === 0) return null;

  const directional =
    stepDirX === 0
      ? sameRow
      : sameRow.filter((item) => (stepDirX > 0 ? item.x > active.x : item.x < active.x));
  if (directional.length === 0) return null;

  const target = [...directional].sort(
    (a, b) => overlapX(rowProposed, b) - overlapX(rowProposed, a),
  )[0]!;
  const thresholdX = Math.min(Math.ceil(Math.min(active.w, target.w) / 2), 2);
  if (overlapX(rowProposed, target) < thresholdX) return null;

  return tryReorderInRow(currentLayout, active, target, cols);
}

/**
 * Разрешает столкновение `proposed` с блоком `item` по канону `react-grid-layout`:
 * если выше `proposed` хватает свободного места (карточка уже прошла мимо высокого блока вниз),
 * блок перепрыгивает НАД `proposed`; иначе мягко сдвигается вниз под `proposed`.
 */
function resolveVerticalCollision(
  item: GridRect,
  proposed: GridRect,
  allExcept: readonly GridRect[],
  cols: number,
): GridRect {
  const aboveY = proposed.y - item.h;
  if (aboveY >= 0) {
    const aboveCandidate: GridRect = { ...item, y: aboveY };
    if (fitsWithoutOverlap(aboveCandidate, [...allExcept, proposed], cols)) {
      return aboveCandidate;
    }
  }
  return { ...item, y: proposed.y + proposed.h };
}

/**
 * Ставит перетаскиваемую карточку `activeId` в дискретную целую ячейку `(cellX, cellY)`:
 * - вызывается ТОЛЬКО при смене целой ячейки (после `snapCellWithHysteresis`), исключая вибрации;
 * - в свободной зоне и узких коридорах скользит по `cellX` даже при отклонении руки по `Y` на ±1;
 * - в одном ряду сдвигает соседей по направлению `stepDirX` через `splice-insert`;
 * - при проходе под высокий блок перебрасывает его выше `active` (как в `react-grid-layout`),
 *   сохраняя верхние пустые ячейки при отпускании.
 */
export function placeDraggedItem(
  currentLayout: readonly GridRect[],
  activeId: string,
  cellX: number,
  cellY: number,
  stepDirX: number,
  _stepDirY: number,
  cols = GRID_COLS,
): GridRect[] {
  const active = currentLayout.find((item) => item.i === activeId);
  if (!active) return [...currentLayout];

  const others = currentLayout.filter((item) => item.i !== activeId);
  const maxBottom = others.reduce((max, item) => Math.max(max, item.y + item.h), 0);
  const targetX = clamp(Math.round(cellX), 0, Math.max(0, cols - active.w));
  const targetY = clamp(Math.round(cellY), 0, maxBottom);
  if (targetX === active.x && targetY === active.y) return currentLayout as GridRect[];

  const proposed: GridRect = { ...active, x: targetX, y: targetY };

  // 1. Целевая ячейка полностью свободна — сразу ставим карточку туда (с фиксацией pinnedId).
  if (fitsWithoutOverlap(proposed, others, cols)) {
    const placed = currentLayout.map((item) => (item.i === activeId ? proposed : item));
    return targetY === active.y ? placed : compactVertical(placed, activeId, cols);
  }

  const collisions = others.filter((item) => rectsOverlap(proposed, item));

  // 2. Горизонтальный ход в пределах своего ряда: скольжение или splice-insert с соседом.
  if (targetY === active.y) {
    const sameRowMoved = tryMoveInSameRow(currentLayout, active, others, targetX, stepDirX, cols);
    if (sameRowMoved) return sameRowMoved;
    if (collisions.some((item) => item.y === active.y)) return currentLayout as GridRect[];
  }

  // 3. Переход между рядами (или наезд сбоку на высокий блок).
  const primary = [...collisions].sort(
    (a, b) => overlapArea(proposed, b) - overlapArea(proposed, a),
  )[0];
  if (!primary) return currentLayout as GridRect[];

  // Защита от случайного смещения руки на 1 строку вверх/вниз при ведении вдоль узкого коридора:
  // вертикальный пробой блокируется, но горизонтальный сдвиг вдоль текущего ряда выполняется!
  if (targetY !== active.y && primary.y !== active.y) {
    const thresholdY = Math.min(Math.ceil(Math.min(active.h, primary.h) / 2), 2);
    if (overlapY(proposed, primary) < thresholdY) {
      const slid = tryMoveInSameRow(currentLayout, active, others, targetX, stepDirX, cols);
      return slid ?? (currentLayout as GridRect[]);
    }
  }

  // Чистый 1-к-1 SWAP двух карточек одинакового размера в разных рядах.
  if (
    collisions.length === 1 &&
    primary.w === active.w &&
    primary.h === active.h &&
    overlapX(proposed, primary) >= Math.ceil(active.w / 2)
  ) {
    const swapped = tryDirectSwap(currentLayout, active, primary, cols);
    if (swapped && !layoutsEqual(swapped, currentLayout)) return swapped;
  }

  // Общий случай: ставим active в proposed, пересечённые блоки перебрасываем выше (если влезли) или ниже.
  const nonColliding = others.filter((item) => !rectsOverlap(proposed, item));
  const placedAbove: GridRect[] = [];
  const pushed = currentLayout.map((item) => {
    if (item.i === activeId) return proposed;
    if (!rectsOverlap(proposed, item)) return item;
    const resolved = resolveVerticalCollision(
      item,
      proposed,
      [...nonColliding, ...placedAbove],
      cols,
    );
    if (resolved.y < proposed.y) placedAbove.push(resolved);
    return resolved;
  });
  return compactVertical(pushed, activeId, cols);
}

/**
 * Одношаговая обёртка над `placeDraggedItem` для обратной совместимости и прямых вызовов.
 */
export function moveItemWithSwap(
  currentLayout: readonly GridRect[],
  activeId: string,
  origin: GridRect,
  rawTargetX: number,
  rawTargetY: number,
  cols = GRID_COLS,
): GridRect[] {
  const cellX = Math.round(rawTargetX);
  const cellY = Math.round(rawTargetY);
  return placeDraggedItem(
    currentLayout,
    activeId,
    cellX,
    cellY,
    Math.sign(cellX - origin.x),
    Math.sign(cellY - origin.y),
    cols,
  );
}
