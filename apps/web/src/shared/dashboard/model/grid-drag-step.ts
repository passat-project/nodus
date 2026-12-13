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
  readonly pointerCol: number;
  readonly pointerRow: number;
  readonly dirX: -1 | 0 | 1;
  readonly dirY: -1 | 0 | 1;
}

/** Результат инкрементального шага перетаскивания поверх текущей раскладки `currentLayout`. */
export interface DragStepResult {
  readonly layout: GridRect[];
  readonly changed: boolean;
  readonly lock: DragSwapLock | null;
}

/** Порог обратного движения курсора (в долях колонки/строки) для снятия блокировки swap. */
const HYSTERESIS_STEP = 0.65;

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
 * Переставляет `active` на слот `hovered` внутри одного горизонтального ряда:
 * в плотном ряду выполняется `splice-insert` (сдвигаются только элементы между `active` и `hovered`),
 * при наличии пустых колонок — прямой 1-к-1 swap.
 */
function tryReorderInRow(
  items: readonly GridRect[],
  active: GridRect,
  hovered: GridRect,
  cols: number,
): GridRect[] | null {
  const rowItems = items.filter((item) => item.y === active.y).sort((a, b) => a.x - b.x);
  const totalW = rowItems.reduce((sum, item) => sum + item.w, 0);
  if (totalW > cols) return null;

  const activeIdx = rowItems.findIndex((item) => item.i === active.i);
  const hoveredIdx = rowItems.findIndex((item) => item.i === hovered.i);
  if (activeIdx === -1 || hoveredIdx === -1 || activeIdx === hoveredIdx) return null;

  const minX = rowItems[0]!.x;
  const maxEnd = Math.max(...rowItems.map((item) => item.x + item.w));
  if (maxEnd - minX !== totalW) {
    return tryDirectSwap(items, active, hovered, cols);
  }

  const nextRow = [...rowItems];
  nextRow.splice(activeIdx, 1);
  nextRow.splice(hoveredIdx, 0, active);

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
  // В ряду есть карточки разной высоты, под которые поджался нижний блок — мягко уплотняем.
  return compactVertical(nextAll, active.i, cols);
}

/** Проверяет, запрещён ли обратный переход с `targetId` текущим направленным гистерезисом. */
function isBlockedByLock(
  lock: DragSwapLock | null,
  targetId: string,
  dirX: -1 | 0 | 1,
  dirY: -1 | 0 | 1,
  pCol: number,
  pRow: number,
): boolean {
  if (!lock || lock.targetId !== targetId) return false;
  if (dirX !== 0 && lock.dirX === -dirX) {
    return dirX === 1
      ? pCol < lock.pointerCol + HYSTERESIS_STEP
      : pCol > lock.pointerCol - HYSTERESIS_STEP;
  }
  if (dirY !== 0 && lock.dirY === -dirY) {
    return dirY === 1
      ? pRow < lock.pointerRow + HYSTERESIS_STEP
      : pRow > lock.pointerRow - HYSTERESIS_STEP;
  }
  return false;
}

/**
 * Инкрементальный шаг перетаскивания поверх текущей раскладки `currentLayout`:
 * - никогда не откатывает уже выполненные сдвиги к исходному `originLayout`;
 * - в одном ряду сдвигает только карточки между текущим слотом и целью (`splice-insert`);
 * - между рядами требует уверенного входа по вертикали и предпочитает чистый 1-к-1 swap;
 * - в 16px зазорах и dead-zone сохраняет `currentLayout` без изменений.
 */
export function stepDragLayout(
  currentLayout: readonly GridRect[],
  activeId: string,
  rawTargetX: number,
  rawTargetY: number,
  cols = GRID_COLS,
  pointerCol?: number,
  pointerRow?: number,
  lock: DragSwapLock | null = null,
): DragStepResult {
  const unchanged = (nextLock: DragSwapLock | null = lock): DragStepResult => ({
    layout: currentLayout as GridRect[],
    changed: false,
    lock: nextLock,
  });

  const active = currentLayout.find((item) => item.i === activeId);
  if (!active) return unchanged();

  const pCol = pointerCol ?? rawTargetX + active.w / 2;
  const pRow = pointerRow ?? rawTargetY + active.h / 2;
  const hitCol = clamp(pCol, 0, cols - 0.001);
  const hitRow = Math.max(0, pRow);

  // Курсор внутри текущего слота самой перетаскиваемой карточки — раскладка стабильна, lock снимается.
  if (
    hitCol >= active.x &&
    hitCol < active.x + active.w &&
    hitRow >= active.y &&
    hitRow < active.y + active.h
  ) {
    return unchanged(null);
  }

  const hovered = currentLayout.find(
    (item) =>
      item.i !== activeId &&
      hitCol >= item.x &&
      hitCol < item.x + item.w &&
      hitRow >= item.y &&
      hitRow < item.y + item.h,
  );

  if (hovered) {
    if (hovered.y === active.y) {
      const dirX: -1 | 1 = hovered.x > active.x ? 1 : -1;
      if (isBlockedByLock(lock, hovered.i, dirX, 0, pCol, pRow)) return unchanged();
      const entryX = Math.min(hovered.w * 0.3, 1.2);
      if (dirX === 1 && hitCol < hovered.x + entryX) return unchanged();
      if (dirX === -1 && hitCol > hovered.x + hovered.w - entryX) return unchanged();

      const reordered = tryReorderInRow(currentLayout, active, hovered, cols);
      if (!reordered || layoutsEqual(reordered, currentLayout)) return unchanged();
      return {
        layout: reordered,
        changed: true,
        lock: { targetId: hovered.i, pointerCol: pCol, pointerRow: pRow, dirX, dirY: 0 },
      };
    }

    const dirY: -1 | 1 = hovered.y > active.y ? 1 : -1;
    if (isBlockedByLock(lock, hovered.i, 0, dirY, pCol, pRow)) return unchanged();
    const entryY = Math.min(hovered.h * 0.28, 1.2);
    if (dirY === 1 && hitRow < hovered.y + entryY) return unchanged();
    if (dirY === -1 && hitRow > hovered.y + hovered.h - entryY) return unchanged();

    const swapped = tryDirectSwap(currentLayout, active, hovered, cols);
    if (swapped && !layoutsEqual(swapped, currentLayout)) {
      return {
        layout: swapped,
        changed: true,
        lock: { targetId: hovered.i, pointerCol: pCol, pointerRow: pRow, dirX: 0, dirY },
      };
    }

    const proposed: GridRect = {
      ...active,
      x: clamp(Math.round(rawTargetX), 0, Math.max(0, cols - active.w)),
      y: hovered.y,
    };
    const pushed = currentLayout.map((item) => {
      if (item.i === activeId) return proposed;
      return rectsOverlap(proposed, item) ? { ...item, y: proposed.y + proposed.h } : item;
    });
    const compacted = compactVertical(pushed, activeId, cols);
    if (layoutsEqual(compacted, currentLayout)) return unchanged();
    return {
      layout: compacted,
      changed: true,
      lock: { targetId: hovered.i, pointerCol: pCol, pointerRow: pRow, dirX: 0, dirY },
    };
  }

  // Свободное пространство вне виджетов (например, правый край неполного ряда или низ полотна).
  const others = currentLayout.filter((item) => item.i !== activeId);
  const maxBottom = others.reduce((max, item) => Math.max(max, item.y + item.h), 0);
  const x = clamp(Math.round(rawTargetX), 0, Math.max(0, cols - active.w));
  const y = clamp(Math.round(rawTargetY), 0, maxBottom);
  if (x === active.x && y === active.y) return unchanged();

  const proposed: GridRect = { ...active, x, y };
  if (!fitsWithoutOverlap(proposed, others, cols)) {
    return unchanged();
  }
  const compacted = compactVertical(
    currentLayout.map((item) => (item.i === activeId ? proposed : item)),
    activeId,
    cols,
  );
  if (layoutsEqual(compacted, currentLayout)) return unchanged();
  return { layout: compacted, changed: true, lock: null };
}

/**
 * Одношаговая обёртка над `stepDragLayout` для обратной совместимости и прямых вызовов.
 * Параметр `_origin` сохранён в сигнатуре для совместимости, шаг выполняется от `currentLayout`.
 */
export function moveItemWithSwap(
  currentLayout: readonly GridRect[],
  activeId: string,
  _origin: GridRect,
  rawTargetX: number,
  rawTargetY: number,
  cols = GRID_COLS,
  pointerCol?: number,
  pointerRow?: number,
): GridRect[] {
  return stepDragLayout(
    currentLayout,
    activeId,
    rawTargetX,
    rawTargetY,
    cols,
    pointerCol,
    pointerRow,
  ).layout;
}
