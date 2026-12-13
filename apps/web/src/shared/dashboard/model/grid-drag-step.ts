import {
  clamp,
  compactVertical,
  fitsWithoutOverlap,
  GRID_COLS,
  layoutsEqual,
  rectsOverlap,
  type GridRect,
} from './grid-layout-engine.js';

/** Направленный гистерезис после перестановки: защищает разноширинные карточки от ping-pong. */
export interface DragSwapLock {
  readonly targetId: string;
  readonly refX: number;
  readonly refY: number;
  readonly dirX: -1 | 0 | 1;
  readonly dirY: -1 | 0 | 1;
}

/** Результат инкрементального шага перетаскивания поверх текущей раскладки `currentLayout`. */
export interface DragStepResult {
  readonly layout: GridRect[];
  readonly changed: boolean;
  readonly lock: DragSwapLock | null;
}

/** Порог обратного смещения карточки (в колонках/строках) для снятия блокировки обратного swap. */
const HYSTERESIS_STEP = 0.55;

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
 * в плотном ряду выполняется `splice-insert` (сдвигаются только элементы между `active` и `target`),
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

/** Проверяет, запрещён ли обратный переход с `targetId` текущим направленным гистерезисом. */
function isBlockedByLock(
  lock: DragSwapLock | null,
  targetId: string,
  dirX: -1 | 0 | 1,
  dirY: -1 | 0 | 1,
  refX: number,
  refY: number,
): boolean {
  if (!lock || lock.targetId !== targetId) return false;
  if (dirX !== 0 && lock.dirX === -dirX) {
    return dirX === 1 ? refX < lock.refX + HYSTERESIS_STEP : refX > lock.refX - HYSTERESIS_STEP;
  }
  if (dirY !== 0 && lock.dirY === -dirY) {
    return dirY === 1 ? refY < lock.refY + HYSTERESIS_STEP : refY > lock.refY - HYSTERESIS_STEP;
  }
  return false;
}

/**
 * Инкрементальный шаг перетаскивания по реальной геометрии карточки `(rawTargetX, rawTargetY)`:
 * - в свободных и узких колонках слот шагает за карточкой по 1 колонке без отставания;
 * - в плотном ряду перещёлкивает ровно при наезде на половину соседа (`splice-insert`), не завися
 *   от того, за какой угол пользователь схватил карточку;
 * - между рядами требует уверенного наезда по вертикали и предпочитает чистый 1-к-1 swap;
 * - никогда не откатывает раскладку к исходному `originLayout`.
 */
export function stepDragLayout(
  currentLayout: readonly GridRect[],
  activeId: string,
  rawTargetX: number,
  rawTargetY: number,
  cols = GRID_COLS,
  lock: DragSwapLock | null = null,
): DragStepResult {
  const unchanged = (nextLock: DragSwapLock | null = lock): DragStepResult => ({
    layout: currentLayout as GridRect[],
    changed: false,
    lock: nextLock,
  });

  const active = currentLayout.find((item) => item.i === activeId);
  if (!active) return unchanged();

  const maxX = Math.max(0, cols - active.w);
  const clampedX = clamp(rawTargetX, 0, maxX);
  const clampedY = Math.max(0, rawTargetY);

  // Карточка почти точно совпала со своим слотом — стабильное состояние, гистерезис снимается.
  if (Math.abs(clampedX - active.x) < 0.35 && Math.abs(clampedY - active.y) < 0.35) {
    return unchanged(null);
  }

  const others = currentLayout.filter((item) => item.i !== activeId);
  const maxBottom = others.reduce((max, item) => Math.max(max, item.y + item.h), 0);
  const snapX = clamp(Math.round(rawTargetX), 0, maxX);
  const snapY = clamp(Math.round(rawTargetY), 0, maxBottom);

  // Шаг 1: свободное место — если целевая ячейка ни с кем не пересекается, слот сразу едет туда.
  if (snapX !== active.x || snapY !== active.y) {
    const snapped: GridRect = { ...active, x: snapX, y: snapY };
    if (fitsWithoutOverlap(snapped, others, cols)) {
      const compacted = compactVertical(
        currentLayout.map((item) => (item.i === activeId ? snapped : item)),
        undefined,
        cols,
      );
      if (!layoutsEqual(compacted, currentLayout)) {
        return { layout: compacted, changed: true, lock: null };
      }
    }
  }

  // Шаг 2: пересечение физического тела перетаскиваемой карточки с соседями.
  const dragged: GridRect = { ...active, x: clampedX, y: clampedY };
  const collisions = others.filter((item) => rectsOverlap(dragged, item));
  if (collisions.length === 0) return unchanged();

  // Приоритет 2А: сосед в том же горизонтальном ряду (пока карточка преимущественно в своём ряду).
  const sameRow = collisions.filter((item) => item.y === active.y);
  const staysInRow = overlapY(dragged, active) >= Math.min(active.h * 0.45, 1.5);
  if (sameRow.length > 0 && staysInRow) {
    const target = [...sameRow].sort((a, b) => overlapX(dragged, b) - overlapX(dragged, a))[0]!;
    const dirX: -1 | 1 = target.x > active.x ? 1 : -1;
    if (isBlockedByLock(lock, target.i, dirX, 0, clampedX, clampedY)) return unchanged();

    const thresholdX = Math.min(Math.min(active.w, target.w) * 0.5, 2.0);
    if (overlapX(dragged, target) < thresholdX) return unchanged();

    const reordered = tryReorderInRow(currentLayout, active, target, cols);
    if (!reordered || layoutsEqual(reordered, currentLayout)) return unchanged();
    return {
      layout: reordered,
      changed: true,
      lock: { targetId: target.i, refX: clampedX, refY: clampedY, dirX, dirY: 0 },
    };
  }

  // Приоритет 2Б: переход в другой ряд (с защитой по вертикали от случайного дрожания руки).
  const otherRow = collisions.filter((item) => item.y !== active.y);
  const target = [...otherRow].sort((a, b) => overlapArea(dragged, b) - overlapArea(dragged, a))[0];
  if (!target) return unchanged();

  const dirY: -1 | 1 = target.y > active.y ? 1 : -1;
  if (isBlockedByLock(lock, target.i, 0, dirY, clampedX, clampedY)) return unchanged();

  const thresholdY = Math.min(Math.min(active.h, target.h) * 0.5, 1.8);
  if (overlapY(dragged, target) < thresholdY) return unchanged();

  const swapped = tryDirectSwap(currentLayout, active, target, cols);
  if (swapped && !layoutsEqual(swapped, currentLayout)) {
    return {
      layout: swapped,
      changed: true,
      lock: { targetId: target.i, refX: clampedX, refY: clampedY, dirX: 0, dirY },
    };
  }

  const proposed: GridRect = { ...active, x: snapX, y: target.y };
  const pushed = currentLayout.map((item) => {
    if (item.i === activeId) return proposed;
    return rectsOverlap(proposed, item) ? { ...item, y: proposed.y + proposed.h } : item;
  });
  const compacted = compactVertical(pushed, activeId, cols);
  if (layoutsEqual(compacted, currentLayout)) return unchanged();
  return {
    layout: compacted,
    changed: true,
    lock: { targetId: target.i, refX: clampedX, refY: clampedY, dirX: 0, dirY },
  };
}

/**
 * Одношаговая обёртка над `stepDragLayout` для обратной совместимости и прямых вызовов.
 */
export function moveItemWithSwap(
  currentLayout: readonly GridRect[],
  activeId: string,
  _origin: GridRect,
  rawTargetX: number,
  rawTargetY: number,
  cols = GRID_COLS,
): GridRect[] {
  return stepDragLayout(currentLayout, activeId, rawTargetX, rawTargetY, cols).layout;
}
