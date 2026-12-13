import type { DashboardWidgetKind } from '@nodus/contracts';

/** Прямоугольник виджета в координатах 12-колоночной сетки полотна (#1201, #1466). */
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
 * Возвращает безопасные минимальные габариты виджета по его типу:
 * - KPI, баннер и Markdown поддерживают компактную высоту `h = 2`;
 * - таблицы и сводные матрицы требуют минимум `w = 4, h = 5`;
 * - графики, рейтинги, медиа и ленты требуют минимум `w = 3, h = 4`.
 */
export function getWidgetMinSize(kind: DashboardWidgetKind): { minW: number; minH: number } {
  if (kind === 'kpi') return { minW: 2, minH: 2 };
  if (kind === 'banner' || kind === 'markdown') return { minW: 3, minH: 2 };
  if (kind === 'pivot' || kind === 'table') return { minW: 4, minH: 5 };
  return { minW: 3, minH: 4 };
}

/** Ограничивает число интервалом `[min, max]`. */
export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Проверяет, пересекаются ли два прямоугольника в координатах сетки. */
export function rectsOverlap(a: GridRect, b: GridRect): boolean {
  if (a.i === b.i) return false;
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

/** Проверяет, свободен ли прямоугольник `candidate` от пересечений со списком `others`. */
export function fitsWithoutOverlap(
  candidate: GridRect,
  others: readonly GridRect[],
  cols: number,
): boolean {
  if (candidate.x < 0 || candidate.y < 0 || candidate.x + candidate.w > cols) return false;
  return others.every((item) => !rectsOverlap(candidate, item));
}

/** Сортирует прямоугольники сверху вниз, слева направо для стабильного уплотнения. */
function sortByTopLeft(items: readonly GridRect[]): GridRect[] {
  return [...items].sort((a, b) => a.y - b.y || a.x - b.x || a.i.localeCompare(b.i));
}

/** Проверяет, совпадают ли координаты всех виджетов в двух раскладках. */
export function layoutsEqual(a: readonly GridRect[], b: readonly GridRect[]): boolean {
  if (a.length !== b.length) return false;
  const byId = new Map(b.map((item) => [item.i, item]));
  return a.every((item) => {
    const other = byId.get(item.i);
    return (
      other !== undefined &&
      other.x === item.x &&
      other.y === item.y &&
      other.w === item.w &&
      other.h === item.h
    );
  });
}

/**
 * Физически прижимает виджеты вверх (как в react-grid-layout): каждый виджет поднимается
 * пошагово от своего текущего `y` до ближайшего препятствия сверху и НЕ телепортируется
 * сквозь стоящие выше блоки в верхние пустые ячейки. При коллизии сдвигается вниз за блок.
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
    let y = Math.max(0, item.y);
    let candidate: GridRect = { ...item, x: clampedX, y };

    // 1. Тянем вверх от текущего y до ближайшего препятствия (без перескока сквозь блоки выше).
    if (fitsWithoutOverlap(candidate, placed, cols)) {
      while (y > 0) {
        const above: GridRect = { ...item, x: clampedX, y: y - 1 };
        if (!fitsWithoutOverlap(above, placed, cols)) break;
        y -= 1;
        candidate = above;
      }
    } else {
      // 2. При коллизии (например, с pinned) сдвигаем вниз за блокирующий виджет.
      while (!fitsWithoutOverlap(candidate, placed, cols)) {
        const blocker = placed.find((other) => rectsOverlap(candidate, other));
        y = blocker ? blocker.y + blocker.h : y + 1;
        candidate = { ...item, x: clampedX, y };
      }
    }
    placed.push(candidate);
  }
  const byId = new Map(placed.map((item) => [item.i, item]));
  return items.map((orig) => byId.get(orig.i) ?? orig);
}

/** Вычисляет новую раскладку сетки при изменении размеров виджета `activeId`. */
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
    return rectsOverlap(resized, item) ? { ...item, y: resized.y + resized.h } : item;
  });
  return compactVertical(updated, activeId, cols);
}

/** Возвращает полную высоту сетки в строках (минимум 4 строки для пустого холста). */
export function computeGridRows(items: readonly GridRect[]): number {
  return Math.max(4, ...items.map((item) => item.y + item.h));
}
