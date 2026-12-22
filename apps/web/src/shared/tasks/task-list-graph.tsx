import { memo, useMemo } from 'react';
import { orthPath, snapPx } from '@nodus/ui/components/node-edge';

import { LEADING_COL_W } from '../views/row-menu.js';
import { uiPx } from '../ui/ui-scale.js';
import type { TaskRow } from './task-tree.js';

/** Геометрия колонки графа: порт уровня d на x = 14 + d·16, локти r=6. */
export const graphX = (depth: number) => uiPx(14 + depth * 16);
/** Ширина колонки графа под максимальную видимую вложенность (универсально
 *  для любой глубины: колонка растёт вместе с деревом, таблица скроллится). */
export const graphWidth = (maxDepth: number) => graphX(maxDepth) + uiPx(24);
export const ROW_H = uiPx(48);
const MID = ROW_H / 2;
const ELBOW = 6;
/** Отступ ребра от края кружка порта (r=7 у веток, r=3 у листьев): линии не
 *  заходят под порт и не торчат из-под него. */
const PORT_GAP = 8;
const LEAF_GAP = 3;
/** X начала колонки графа внутри строки: px-4 (16) + ведущая колонка
 *  (выбор+меню, вердикт 15.09.2026) + gap-3 (12) — оверлей сдвигается за ней
 *  (урок: добавление колонки ПЕРЕД графовой требует сдвига оверлея). */
const GRAPH_LEFT = uiPx(16) + LEADING_COL_W + uiPx(12);

const midY = (index: number) => index * ROW_H + MID;

interface Edge {
  /** Стабильный id ребра: ключ React не зависит от индекса строки, поэтому
   *  при раскрытии другой ветки существующие рёбра не перемонтируются. */
  id: string;
  d: string;
  delayIndex: number;
}

/** Предел строк для стартового каскадного draw-on: на крупных списках
 *  анимируем только первую видимую порцию, чтобы не нагружать композитор. */
const MAX_INITIAL_REVEAL_ROWS = 80;

/** Собирает индексы прямых детей для каждой строки за один проход O(N) по
 *  DFS-порядку (стек предков по глубине). */
function collectDirectChildren(rows: TaskRow[]): number[][] {
  const childrenByRow: number[][] = Array.from({ length: rows.length }, () => []);
  const stack: number[] = [];
  rows.forEach((row, index) => {
    while (stack.length > 0 && (rows[stack[stack.length - 1] ?? 0]?.depth ?? 0) >= row.depth) {
      stack.pop();
    }
    const parentIndex = stack[stack.length - 1];
    if (parentIndex !== undefined && rows[parentIndex]?.depth === row.depth - 1) {
      childrenByRow[parentIndex]?.push(index);
    }
    stack.push(index);
  });
  return childrenByRow;
}

/**
 * Граф вложенности списка — единый SVG-оверлей поверх строк (одна система
 * координат, hairline-snap). Каждое ребро рисуется РОВНО ОДИН раз: ствол ветки
 * — один путь от нижнего края кружка родителя до последнего ребёнка (со
 * скруглённым локтем в его горизонталь), отводы остальных детей — отдельные
 * горизонтали от ствола (Т-стык). Никаких накладывающихся штрихов: яркость и
 * толщина одинаковы по всей длине. Каскадное построение: ствол получает
 * draw-on по индексу родителя, отводы — по индексу ребёнка (граф прорастает
 * сверху вниз при раскрытии). Анимируется ТОЛЬКО раскрытая ветка: от ствола
 * раскрытой строки до конца её видимого поддерева; ветки ниже не переигрываются
 * (#1018).
 */
export const TaskListTree = memo(function TaskListTree({
  rows,
  width,
  reveal,
}: {
  rows: TaskRow[];
  width: number;
  /** Раскрытая задача: `taskId` — её id; null — стартовая загрузка (каскад
   *  по первой видимой порции списка); null целиком — анимации нет (сворачивание). */
  reveal: { taskId: string | null; key: number } | null;
}) {
  const { edges, revealFrom, revealTo } = useMemo(() => {
    const nextEdges: Edge[] = [];
    const from =
      reveal === null
        ? -1
        : reveal.taskId === null
          ? 0
          : rows.findIndex((row) => row.task.id === reveal.taskId);
    let to = -1;
    if (from >= 0) {
      if (reveal?.taskId === null) {
        to = Math.min(rows.length - 1, MAX_INITIAL_REVEAL_ROWS - 1);
      } else {
        // Конец поддерева — последняя строка ниже по глубине: идём до первого
        // узла не глубже родителя (верно и при вложенных свёрнутых ветках,
        // в отличие от childCount).
        const depth = rows[from]?.depth ?? 0;
        to = from;
        for (let j = from + 1; j < rows.length; j += 1) {
          const below = rows[j];
          if (!below || below.depth <= depth) break;
          to = j;
        }
      }
    }

    const childrenByRow = collectDirectChildren(rows);
    rows.forEach((row, index) => {
      if (!row.hasChildren) return;
      const children = childrenByRow[index] ?? [];
      if (children.length === 0) return;

      const px = snapPx(graphX(row.depth));
      const top = snapPx(midY(index) + PORT_GAP);
      const lastIndex = children[children.length - 1] ?? index;
      const lastRow = rows[lastIndex];
      if (!lastRow) return;
      const lastCy = snapPx(midY(lastIndex));
      const lastStop = lastRow.hasChildren ? PORT_GAP : LEAF_GAP;
      const lastCx = snapPx(graphX(lastRow.depth) - lastStop);

      nextEdges.push({
        id: `stem:${row.task.id}`,
        d: orthPath(
          [
            { x: px, y: top },
            { x: px, y: lastCy },
            { x: lastCx, y: lastCy },
          ],
          ELBOW,
        ),
        delayIndex: index,
      });

      for (const childIndex of children.slice(0, -1)) {
        const child = rows[childIndex];
        if (!child) continue;
        const cy = snapPx(midY(childIndex));
        const stop = child.hasChildren ? PORT_GAP : LEAF_GAP;
        const cx = snapPx(graphX(child.depth) - stop);
        nextEdges.push({
          id: `branch:${row.task.id}:${child.task.id}`,
          d: `M${px},${cy} L${cx},${cy}`,
          delayIndex: childIndex,
        });
      }
    });

    return { edges: nextEdges, revealFrom: from, revealTo: to };
  }, [rows, reveal]);

  const height = rows.length * ROW_H;

  return (
    <svg
      aria-hidden
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className="pointer-events-none absolute top-0 text-edge"
      style={{ left: GRAPH_LEFT }}
    >
      {edges.map((edge) => {
        const animated =
          reveal !== null && edge.delayIndex >= revealFrom && edge.delayIndex <= revealTo;
        return (
          <path
            // Анимируемое ребро перемонтируется ради перезапуска draw-on;
            // остальные живут с прежним DOM-узлом (#1018) — иначе при
            // раскрытии соседней ветки «дёргается» уже нарисованная связь.
            key={animated ? `${reveal?.key ?? 0}:${edge.id}` : `static:${edge.id}`}
            d={edge.d}
            fill="none"
            stroke="currentColor"
            strokeWidth={1}
            pathLength={animated ? 1 : undefined}
            className={animated ? 'node-edge-draw' : undefined}
            style={
              animated
                ? {
                    animationDelay: `${Math.min((edge.delayIndex - revealFrom) * 28, 700)}ms`,
                    animationDuration: '0.3s',
                  }
                : undefined
            }
          />
        );
      })}
      {rows.map((row, index) =>
        row.hasChildren ? null : (
          <circle
            key={row.task.id}
            cx={snapPx(graphX(row.depth))}
            cy={snapPx(midY(index))}
            r={3}
            className="fill-port/60"
          />
        ),
      )}
    </svg>
  );
});
