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

/** Пытается выполнить прямой 1-к-1 обмен местами (SWAP) между `origin` и `target`. */
function tryDirectSwap(
  items: readonly GridRect[],
  origin: GridRect,
  target: GridRect,
  cols: number,
): GridRect[] | null {
  const others = items.filter((item) => item.i !== origin.i && item.i !== target.i);
  const swappedActive: GridRect = {
    ...origin,
    x: clamp(target.x, 0, Math.max(0, cols - origin.w)),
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
      if (item.i === origin.i) return swappedActive;
      if (item.i === target.i) return swappedTarget;
      return item;
    });
  }
  return null;
}

/**
 * Раскладывает перетаскиваемую карточку `origin` на координате `targetX` в пределах её
 * исходного горизонтального ряда `origin.y` (от замороженного `originLayout`):
 * - в свободной/узкой зоне ставит карточку точно на `(targetX, origin.y)`;
 * - в плотном ряду выбирает ближайший слот `slotX[k]` через `splice-insert` — строго
 *   монотонная функция без откатов и без осцилляций для разноширинных блоков (`8+4`, `4+3+5`).
 */
function layoutInOriginRow(
  originLayout: readonly GridRect[],
  origin: GridRect,
  originOthers: readonly GridRect[],
  targetX: number,
  cols: number,
): GridRect[] | null {
  if (targetX === origin.x) return originLayout as GridRect[];

  const rowProposed: GridRect = { ...origin, x: targetX, y: origin.y };
  if (fitsWithoutOverlap(rowProposed, originOthers, cols)) {
    return originLayout.map((item) => (item.i === origin.i ? rowProposed : item));
  }

  const rowItems = originLayout.filter((item) => item.y === origin.y).sort((a, b) => a.x - b.x);
  const totalW = rowItems.reduce((sum, item) => sum + item.w, 0);
  const originIdx = rowItems.findIndex((item) => item.i === origin.i);
  if (originIdx === -1) return null;

  const minX = rowItems[0]!.x;
  const maxEnd = Math.max(...rowItems.map((item) => item.x + item.w));
  const isContiguous = maxEnd - minX === totalW && totalW <= cols;

  if (isContiguous && rowItems.length > 1) {
    const othersInRow = rowItems.filter((item) => item.i !== origin.i);
    let bestIdx = originIdx;
    let bestDist = Infinity;
    let cursorX = minX;

    // Перебираем все позиции вставки `k` и ищем ту, чей слот `cursorX` ближе всего к `targetX`.
    // При равенстве расстояний (середина пути) выбираем сдвиг в сторону движения от `origin.x`.
    for (let k = 0; k <= othersInRow.length; k += 1) {
      const dist = Math.abs(cursorX - targetX);
      const prefersMove =
        dist === bestDist &&
        bestIdx === originIdx &&
        k !== originIdx &&
        Math.sign(k - originIdx) === Math.sign(targetX - origin.x);
      if (dist < bestDist || prefersMove) {
        bestDist = dist;
        bestIdx = k;
      }
      if (k < othersInRow.length) cursorX += othersInRow[k]!.w;
    }

    if (bestIdx === originIdx) return originLayout as GridRect[];

    const nextRow = [...othersInRow];
    nextRow.splice(bestIdx, 0, origin);
    let packX = minX;
    const packedRow: GridRect[] = [];
    for (const item of nextRow) {
      packedRow.push({ ...item, x: packX, y: origin.y });
      packX += item.w;
    }
    if (packX > cols) return null;

    const byId = new Map(packedRow.map((item) => [item.i, item]));
    const nextAll = originLayout.map((orig) => byId.get(orig.i) ?? orig);
    const rowIds = new Set(packedRow.map((item) => item.i));
    const outside = originLayout.filter((item) => !rowIds.has(item.i));
    if (packedRow.every((item) => fitsWithoutOverlap(item, outside, cols))) {
      return nextAll;
    }
    return compactVertical(nextAll, origin.i, cols);
  }

  // Неплотный ряд с пустыми колонками: пробуем прямой 1-к-1 SWAP с перекрытой карточкой ряда.
  const sameRowColliders = originOthers.filter(
    (item) => item.y === origin.y && rectsOverlap(rowProposed, item),
  );
  if (sameRowColliders.length === 0) return null;
  const target = [...sameRowColliders].sort(
    (a, b) => overlapX(rowProposed, b) - overlapX(rowProposed, a),
  )[0]!;
  const thresholdX = Math.min(Math.ceil(Math.min(origin.w, target.w) / 2), 2);
  if (overlapX(rowProposed, target) < thresholdX) return originLayout as GridRect[];
  return tryDirectSwap(originLayout, origin, target, cols) ?? (originLayout as GridRect[]);
}

/**
 * Чистая детерминированная раскладка перетаскивания СТРОГО от замороженного `originLayout`:
 * - протаскивание карточки через любые графики и возврат на место никогда не «разбуривает»
 *   дашборд — пройденные блоки автоматически стоят на своих исходных местах из `originLayout`;
 * - в исходном ряду (`targetY === origin.y`) работает монотонный `splice-insert` по ближайшему
 *   слоту (без откатов и ping-pong);
 * - при отклонении руки по Y на 1 строку в узких коридорах сохраняет горизонтальное скольжение;
 * - в других рядах сдвигает только реально перекрытые блоки (либо 1-к-1 SWAP равных карточек).
 */
export function computeDragLayoutFromOrigin(
  originLayout: readonly GridRect[],
  activeId: string,
  cellX: number,
  cellY: number,
  cols = GRID_COLS,
): GridRect[] {
  const origin = originLayout.find((item) => item.i === activeId);
  if (!origin) return [...originLayout];

  const originOthers = originLayout.filter((item) => item.i !== activeId);
  const maxBottom = originOthers.reduce((max, item) => Math.max(max, item.y + item.h), 0);
  const targetX = clamp(Math.round(cellX), 0, Math.max(0, cols - origin.w));
  const targetY = clamp(Math.round(cellY), 0, maxBottom);

  // Возврат в исходную ячейку — 100% точное восстановление `originLayout`.
  if (targetX === origin.x && targetY === origin.y) return originLayout as GridRect[];

  // 1. Движение в пределах своего исходного ряда.
  if (targetY === origin.y) {
    const inRow = layoutInOriginRow(originLayout, origin, originOthers, targetX, cols);
    if (inRow) return inRow;
  }

  const proposed: GridRect = { ...origin, x: targetX, y: targetY };

  // 2. Свободная ячейка вне перекрытий — ставим карточку туда, остальные остаются на своих местах.
  if (fitsWithoutOverlap(proposed, originOthers, cols)) {
    const placed = originLayout.map((item) => (item.i === activeId ? proposed : item));
    return targetY === origin.y ? placed : compactVertical(placed, activeId, cols);
  }

  const collisions = originOthers.filter((item) => rectsOverlap(proposed, item));
  const primary = [...collisions].sort(
    (a, b) => overlapArea(proposed, b) - overlapArea(proposed, a),
  )[0];
  if (!primary) return originLayout as GridRect[];

  // 3. Защита от случайного смещения руки на 1 строку вверх/вниз от `origin.y`:
  // вертикальный пробой блокируется, а горизонтальный сдвиг вдоль исходного ряда выполняется.
  if (targetY !== origin.y && primary.y !== origin.y && Math.abs(targetY - origin.y) === 1) {
    const thresholdY = Math.min(Math.ceil(Math.min(origin.h, primary.h) / 2), 2);
    if (overlapY(proposed, primary) < thresholdY) {
      return (
        layoutInOriginRow(originLayout, origin, originOthers, targetX, cols) ??
        (originLayout as GridRect[])
      );
    }
  }

  // 4. Чистый 1-к-1 SWAP двух карточек одинакового размера в разных рядах.
  if (
    collisions.length === 1 &&
    primary.w === origin.w &&
    primary.h === origin.h &&
    overlapX(proposed, primary) >= Math.ceil(origin.w / 2) &&
    overlapY(proposed, primary) >= Math.ceil(origin.h / 2)
  ) {
    const swapped = tryDirectSwap(originLayout, origin, primary, cols);
    if (swapped && !layoutsEqual(swapped, originLayout)) return swapped;
  }

  // 5. Общий случай в другом ряду: сдвигаем вниз ТОЛЬКО реально перекрытые с `proposed` блоки,
  // а все уже пройденные карточки остаются на своих исходных местах из `originLayout`.
  const pushed = originLayout.map((item) => {
    if (item.i === activeId) return proposed;
    return rectsOverlap(proposed, item) ? { ...item, y: proposed.y + proposed.h } : item;
  });
  return compactVertical(pushed, activeId, cols);
}

/**
 * Одношаговая обёртка над `computeDragLayoutFromOrigin` для обратной совместимости и тестов.
 */
export function moveItemWithSwap(
  originLayout: readonly GridRect[],
  activeId: string,
  _origin: GridRect,
  rawTargetX: number,
  rawTargetY: number,
  cols = GRID_COLS,
): GridRect[] {
  return computeDragLayoutFromOrigin(
    originLayout,
    activeId,
    Math.round(rawTargetX),
    Math.round(rawTargetY),
    cols,
  );
}
