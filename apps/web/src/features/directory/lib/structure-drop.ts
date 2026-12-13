import type { DepartmentNode } from '@nodus/contracts';

import { findDepartment } from './department-tree.js';
import { MAX_COMB_COLUMNS, resolveChildrenLayout, type ReorderMove } from './structure-columns.js';

/** Экранный прямоугольник карточки для расчёта цели сброса (не зависит от зума полотна). */
export interface DropRect {
  id: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** Колонка гребёнки с измеренными экранными прямоугольниками своих карточек. */
export interface DropColumn {
  columnIndex: number;
  items: DropRect[];
}

/** Визуальная цель сброса, синхронная с итоговым `ReorderMove`. */
export type StructureDrop =
  | { move: Extract<ReorderMove, { mode: 'row' }>; indicator: { kind: 'row'; index: number } }
  | {
      move: Extract<ReorderMove, { mode: 'comb' }>;
      indicator: { kind: 'comb'; column: number; index: number } | { kind: 'new-column' };
    };

/** Порог вправо от последней колонки (экранные px), при котором активируется слот новой колонки. */
const NEW_COLUMN_GAP_PX = 16;

/**
 * Вычисляет целевой слот вставки в горизонтальном ряду по X-координате курсора (#1483).
 */
export function resolveRowDrop(clientX: number, items: readonly DropRect[]): StructureDrop | null {
  if (items.length === 0) return null;
  const sorted = [...items].sort((a, b) => a.left - b.left);
  let targetIndex = sorted.length;
  for (let index = 0; index < sorted.length; index += 1) {
    const rect = sorted[index]!;
    const midX = (rect.left + rect.right) / 2;
    if (clientX < midX) {
      targetIndex = index;
      break;
    }
  }
  return {
    move: { mode: 'row', targetIndex },
    indicator: { kind: 'row', index: targetIndex },
  };
}

/**
 * Вычисляет целевую колонку и позицию вставки в колоночной гребёнке (#1483):
 * - курсор правее последней колонки (если колонок меньше лимита и перетаскивается
 *   не единственная карточка последней колонки) открывает слот новой колонки справа;
 * - иначе выбирается ближайшая колонка по горизонтали и слот по вертикали.
 */
export function resolveCombDrop(
  point: { x: number; y: number },
  columns: readonly DropColumn[],
  draggedId: string,
): StructureDrop | null {
  const nonEmpty = columns.filter((col) => col.items.length > 0);
  if (nonEmpty.length === 0) return null;

  const bounds = nonEmpty.map((col) => {
    const left = Math.min(...col.items.map((item) => item.left));
    const right = Math.max(...col.items.map((item) => item.right));
    const sortedItems = [...col.items].sort((a, b) => a.top - b.top);
    return { columnIndex: col.columnIndex, left, right, items: sortedItems };
  });

  const last = bounds[bounds.length - 1]!;
  const draggedOnlyInLast = last.items.length === 1 && last.items[0]?.id === draggedId;
  const canCreateColumn = bounds.length < MAX_COMB_COLUMNS && !draggedOnlyInLast;

  if (canCreateColumn && point.x > last.right + NEW_COLUMN_GAP_PX) {
    return {
      move: { mode: 'comb', targetColumn: bounds.length, targetIndex: 0 },
      indicator: { kind: 'new-column' },
    };
  }

  let best = bounds[0]!;
  let bestDist = Infinity;
  for (const col of bounds) {
    const dist =
      point.x < col.left ? col.left - point.x : point.x > col.right ? point.x - col.right : 0;
    if (dist < bestDist) {
      bestDist = dist;
      best = col;
    }
  }

  let targetIndex = best.items.length;
  for (let index = 0; index < best.items.length; index += 1) {
    const rect = best.items[index]!;
    const midY = (rect.top + rect.bottom) / 2;
    if (point.y < midY) {
      targetIndex = index;
      break;
    }
  }

  return {
    move: { mode: 'comb', targetColumn: best.columnIndex, targetIndex },
    indicator: { kind: 'comb', column: best.columnIndex, index: targetIndex },
  };
}

/** Закэшированная геометрия соседей одного родителя на время активного драга (#1483). */
export type CachedDropLayout =
  { mode: 'row'; items: DropRect[] } | { mode: 'comb'; columns: DropColumn[] };

/** Проверяет равенство двух целей сброса, чтобы не вызывать лишний `setState`. */
export function sameStructureDrop(a: StructureDrop | null, b: StructureDrop | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.indicator.kind !== b.indicator.kind) return false;
  if (a.indicator.kind === 'row' && b.indicator.kind === 'row') {
    return a.indicator.index === b.indicator.index;
  }
  if (a.indicator.kind === 'comb' && b.indicator.kind === 'comb') {
    return a.indicator.column === b.indicator.column && a.indicator.index === b.indicator.index;
  }
  return true;
}

/** Снимает экранные прямоугольники всех соседей родителя при старте драга и смене панорамы/зума. */
export function snapshotDropLayout(
  roots: DepartmentNode[],
  parentId: string,
  nodeMap: ReadonlyMap<string, HTMLDivElement> | null | undefined,
): CachedDropLayout | null {
  const parent = findDepartment(roots, parentId);
  if (!parent) return null;
  const layout = resolveChildrenLayout(parent.children);
  const readRect = (id: string): DropRect | null => {
    const element = nodeMap?.get(id);
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    return { id, left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
  };
  if (layout.mode === 'row') {
    return {
      mode: 'row',
      items: layout.items
        .map((child) => readRect(child.id))
        .filter((rect): rect is DropRect => rect !== null),
    };
  }
  return {
    mode: 'comb',
    columns: layout.columns.map((column, columnIndex) => ({
      columnIndex,
      items: column
        .map((child) => readRect(child.id))
        .filter((rect): rect is DropRect => rect !== null),
    })),
  };
}

/** Вычисляет цель сброса по закэшированным прямоугольникам без reflow DOM. */
export function resolveCachedDrop(
  point: { x: number; y: number },
  cachedLayout: CachedDropLayout | null,
  draggedId: string,
): StructureDrop | null {
  if (!cachedLayout) return null;
  if (cachedLayout.mode === 'row') return resolveRowDrop(point.x, cachedLayout.items);
  return resolveCombDrop(point, cachedLayout.columns, draggedId);
}
