import type { DepartmentLayoutItem, DepartmentNode } from '@nodus/contracts';

/** Минимальное число прямых детей для автоматического перехода в колоночную гребёнку (#1483). */
export const COMB_MIN_CHILDREN = 7;

/** Максимальное число колонок в гребёнке при перетаскивании (#1483). */
export const MAX_COMB_COLUMNS = 8;

/** Итоговая раскладка дочерних карточек подразделения: строка или колоночная гребёнка. */
export type ChildrenLayout =
  { mode: 'row'; items: DepartmentNode[] } | { mode: 'comb'; columns: DepartmentNode[][] };

/** Цель перестановки карточки среди соседей одного родителя. */
export type ReorderMove =
  | { mode: 'row'; targetIndex: number }
  | { mode: 'comb'; targetColumn: number; targetIndex: number };

/**
 * Автоматическое число колонок для широкого уровня без ручной раскладки (#1483):
 * подбирает компактное соотношение ширины и высоты (до 6 колонок).
 */
export function autoColumnCount(count: number): number {
  if (count < COMB_MIN_CHILDREN) return 1;
  if (count <= 10) return 2;
  if (count <= 18) return 3;
  if (count <= 28) return 4;
  if (count <= 40) return 5;
  return 6;
}

/**
 * Разбивает прямых детей подразделения на горизонтальный ряд или колонки гребёнки (#1483):
 * - без ручных колонок (`layoutColumn == null` у всех): до 6 детей — ряд, от 7 — авто-гребёнка;
 * - с ручными колонками: непустые колонки идут по возрастанию индекса (пустоты схлопываются),
 *   а новые/перенесённые узлы (`layoutColumn == null`) добавляются в конец последней колонки,
 *   не сдвигая соседние колонки.
 */
export function resolveChildrenLayout(children: readonly DepartmentNode[]): ChildrenLayout {
  if (children.length === 0) return { mode: 'row', items: [] };

  const hasManual = children.some((child) => child.layoutColumn != null);
  if (!hasManual) {
    if (children.length < COMB_MIN_CHILDREN) {
      return { mode: 'row', items: [...children] };
    }
    const columnCount = autoColumnCount(children.length);
    const baseSize = Math.floor(children.length / columnCount);
    const extra = children.length % columnCount;
    const columns: DepartmentNode[][] = [];
    let offset = 0;
    for (let index = 0; index < columnCount; index += 1) {
      const size = baseSize + (index < extra ? 1 : 0);
      columns.push(children.slice(offset, offset + size));
      offset += size;
    }
    return { mode: 'comb', columns };
  }

  const byColumn = new Map<number, DepartmentNode[]>();
  const unassigned: DepartmentNode[] = [];
  for (const child of children) {
    if (child.layoutColumn == null) {
      unassigned.push(child);
      continue;
    }
    const list = byColumn.get(child.layoutColumn) ?? [];
    list.push(child);
    byColumn.set(child.layoutColumn, list);
  }

  const columns = [...byColumn.entries()]
    .sort(([left], [right]) => left - right)
    .map(([, list]) => list)
    .filter((list) => list.length > 0);

  if (unassigned.length > 0) {
    if (columns.length === 0) columns.push([...unassigned]);
    else columns[columns.length - 1]!.push(...unassigned);
  }

  if (columns.length < 2 && children.length < COMB_MIN_CHILDREN) {
    return { mode: 'row', items: columns.flat() };
  }

  return { mode: 'comb', columns };
}

/**
 * Вычисляет новый массив `{ id, sortOrder, layoutColumn }` после перетаскивания
 * карточки `draggedId` среди детей одного родителя (#1483). Возвращает `null`,
 * если итоговое положение и колонки не изменились (no-op без сетевого запроса).
 */
export function buildReorderItems(
  children: readonly DepartmentNode[],
  draggedId: string,
  move: ReorderMove,
): DepartmentLayoutItem[] | null {
  if (children.length === 0) return null;

  if (move.mode === 'row') {
    const layout = resolveChildrenLayout(children);
    const ordered = layout.mode === 'row' ? layout.items : layout.columns.flat();
    const sourceIndex = ordered.findIndex((child) => child.id === draggedId);
    if (sourceIndex === -1) return null;
    const clampedTarget = Math.max(0, Math.min(ordered.length, move.targetIndex));
    const insertionIndex = clampedTarget > sourceIndex ? clampedTarget - 1 : clampedTarget;
    if (insertionIndex === sourceIndex) return null;
    const next = [...ordered];
    const [moved] = next.splice(sourceIndex, 1);
    if (!moved) return null;
    next.splice(insertionIndex, 0, moved);
    return next.map((node, index) => ({
      id: node.id,
      sortOrder: index,
      layoutColumn: null,
    }));
  }

  const layout = resolveChildrenLayout(children);
  const currentColumns =
    layout.mode === 'comb' ? layout.columns.map((column) => [...column]) : [layout.items.slice()];

  let sourceCol = -1;
  let sourceIdx = -1;
  for (let colIndex = 0; colIndex < currentColumns.length; colIndex += 1) {
    const idx = currentColumns[colIndex]!.findIndex((child) => child.id === draggedId);
    if (idx !== -1) {
      sourceCol = colIndex;
      sourceIdx = idx;
      break;
    }
  }
  if (sourceCol === -1 || sourceIdx === -1) return null;

  const isNewColumn = move.targetColumn >= currentColumns.length;
  if (isNewColumn && currentColumns.length >= MAX_COMB_COLUMNS) return null;
  // Перетаскивание единственной карточки последней колонки в «новую» справа ничего не меняет.
  if (
    isNewColumn &&
    sourceCol === currentColumns.length - 1 &&
    currentColumns[sourceCol]!.length === 1
  ) {
    return null;
  }

  const [moved] = currentColumns[sourceCol]!.splice(sourceIdx, 1);
  if (!moved) return null;

  if (isNewColumn) {
    currentColumns.push([moved]);
  } else {
    const targetCol = Math.max(0, Math.min(currentColumns.length - 1, move.targetColumn));
    const colList = currentColumns[targetCol]!;
    const adjustedIndex =
      targetCol === sourceCol && move.targetIndex > sourceIdx
        ? move.targetIndex - 1
        : move.targetIndex;
    const clampedIndex = Math.max(0, Math.min(colList.length, adjustedIndex));
    colList.splice(clampedIndex, 0, moved);
  }

  // Убираем опустевшие колонки и формируем сквозной sortOrder по колонкам сверху вниз.
  // Если осталось меньше COMB_MIN_CHILDREN детей и все сведены в одну колонку,
  // сбрасываем layoutColumn в null, чтобы уровень чисто вернулся в горизонтальный ряд.
  const normalizedColumns = currentColumns.filter((column) => column.length > 0);
  const collapseToRow = normalizedColumns.length === 1 && children.length < COMB_MIN_CHILDREN;
  const nextItems: DepartmentLayoutItem[] = [];
  let order = 0;
  for (let colIndex = 0; colIndex < normalizedColumns.length; colIndex += 1) {
    for (const node of normalizedColumns[colIndex]!) {
      nextItems.push({
        id: node.id,
        sortOrder: order,
        layoutColumn: collapseToRow ? null : colIndex,
      });
      order += 1;
    }
  }

  // Сравниваем с визуальной исходной раскладкой: если карточка вернулась на то же место, это no-op.
  const previousLayout = resolveChildrenLayout(children);
  const previousColumns =
    previousLayout.mode === 'comb' ? previousLayout.columns : [previousLayout.items];
  const sameVisual =
    previousColumns.length === normalizedColumns.length &&
    previousColumns.every(
      (col, colIndex) =>
        col.length === normalizedColumns[colIndex]!.length &&
        col.every((node, idx) => node.id === normalizedColumns[colIndex]![idx]!.id),
    );
  if (sameVisual) return null;

  return nextItems;
}

/** Режим выхода ствола раскрытого узла из колоночной гребёнки (#1483). */
export type CombEscapeMode = 'corridor' | 'straight';

/** Элемент связи дерева с метаданными колоночной гребёнки для `useTreeEdges` (#1483). */
export interface StructureLinkDescriptor {
  parent: string;
  child: string;
  combColumn?: number;
  /** `corridor` — обвод по правому коридору (есть сосед ниже в колонке);
   *  `straight` — прямой спуск ниже всей гребёнки (последний узел короткой колонки). */
  combEscape?: CombEscapeMode;
}

/**
 * Собирает рёбра видимого дерева с пометками колонок гребёнки и режимом
 * выхода ствола (`corridor` / `straight`) для раскрытых узлов внутри гребёнки (#1483).
 */
export function buildStructureLinks(
  roots: readonly DepartmentNode[],
  childrenOf: (node: DepartmentNode) => DepartmentNode[],
): StructureLinkDescriptor[] {
  const list: StructureLinkDescriptor[] = [];
  const walk = (
    nodes: readonly DepartmentNode[],
    escapeByNodeId = new Map<string, CombEscapeMode>(),
  ) => {
    for (const node of nodes) {
      const children = childrenOf(node);
      if (children.length === 0) continue;
      const parentEscape = escapeByNodeId.get(node.id);
      const layout = resolveChildrenLayout(children);
      if (layout.mode === 'comb') {
        const nextEscape = new Map<string, CombEscapeMode>();
        const maxColumnLen = Math.max(0, ...layout.columns.map((column) => column.length));
        for (let colIndex = 0; colIndex < layout.columns.length; colIndex += 1) {
          const column = layout.columns[colIndex]!;
          for (let itemIndex = 0; itemIndex < column.length; itemIndex += 1) {
            const child = column[itemIndex]!;
            list.push({
              parent: node.id,
              child: child.id,
              combColumn: colIndex,
              ...(parentEscape ? { combEscape: parentEscape } : {}),
            });
            if (itemIndex < column.length - 1) {
              nextEscape.set(child.id, 'corridor');
            } else if (column.length < maxColumnLen) {
              nextEscape.set(child.id, 'straight');
            }
          }
        }
        walk(children, nextEscape);
      } else {
        for (const child of children) {
          list.push({
            parent: node.id,
            child: child.id,
            ...(parentEscape ? { combEscape: parentEscape } : {}),
          });
        }
        walk(children);
      }
    }
  };
  walk(roots);
  return list;
}

/** Плоский обход всех узлов дерева (для одноразового скрытого замера высот, #1483). */
export function flattenStructureNodes(roots: readonly DepartmentNode[]): DepartmentNode[] {
  const result: DepartmentNode[] = [];
  const walk = (nodes: readonly DepartmentNode[]) => {
    for (const node of nodes) {
      result.push(node);
      walk(node.children);
    }
  };
  walk(roots);
  return result;
}
