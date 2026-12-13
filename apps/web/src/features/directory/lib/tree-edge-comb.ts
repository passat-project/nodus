import { uiPx } from '../../../shared/ui/ui-scale.js';
import {
  ELBOW,
  elbowLength,
  PORT_GAP,
  snapBoard,
  type EdgePort,
  type EdgeSegment,
  type TreeBox,
  type TreeEdges,
  type TreeRoute,
} from './tree-edge-geometry.js';

/** Расстояние влево от левой грани карточек колонки до вертикальной шины гребёнки (#1483). */
export const COMB_RAIL_OFFSET = uiPx(20);
/** Расстояние вправо от правой грани карточки до свободного коридора обхода (#1483). */
export const COMB_CORRIDOR_OFFSET = uiPx(10);
/** Вертикальный выступ от низа карточки до середины межстрочного зазора (gap-8 = 32 px). */
const ESCAPE_GAP_OFFSET = uiPx(16);
/** Радиус поворота из низа карточки в межстрочный зазор. */
const ESCAPE_TURN_R = uiPx(8);
/** Расстояние над верхним рядом детей, где начинается шина после обхода гребёнки. */
const ESCAPE_ENTRY_ABOVE_KIDS = uiPx(48);

interface CombKid {
  id: string;
  left: number;
  top: number;
  midY: number;
  endX: number;
  portX: number;
}

interface CombColumn {
  colIndex: number;
  railX: number;
  kids: CombKid[];
  lastMidY: number;
  topR: number;
  armR: number;
}

/** Входной элемент колонки гребёнки с измеренным прямоугольником карточки. */
export interface CombChildBox {
  id: string;
  combColumn: number;
  box: TreeBox;
}

/**
 * Геометрия рёбер колоночной гребёнки (#1483) в грамматике контура Nodus:
 * ствол родителя расходится верхней горизонтальной шиной (двойное слияние дуг
 * без тройников) на вертикальные шины слева от каждой колонки; вертикальная
 * шина оканчивается на центре нижней карточки колонки (без хвоста), а к каждой
 * карточке отходит касательный локоть `ELBOW` (8 px) в левый порт `r = 3`.
 */
export function buildCombEdges(
  parentId: string,
  from: TreeBox,
  entries: readonly CombChildBox[],
  zoom: number,
): TreeEdges {
  const segments: EdgeSegment[] = [];
  const ports: EdgePort[] = [];
  const routes: TreeRoute[] = [];
  if (entries.length === 0) return { segments, ports, routes };

  const grouped = new Map<number, CombChildBox[]>();
  for (const entry of entries) {
    const list = grouped.get(entry.combColumn) ?? [];
    list.push(entry);
    grouped.set(entry.combColumn, list);
  }

  const y0 = from.y + from.h;
  const trunkX = snapBoard(from.x, zoom);
  const topY = Math.min(...entries.map((entry) => entry.box.y));
  const busY = snapBoard((y0 + topY) / 2, zoom);

  const cols: CombColumn[] = [...grouped.entries()]
    .sort(([left], [right]) => left - right)
    .map(([colIndex, list]) => {
      const sorted = [...list].sort((a, b) => a.box.y - b.box.y);
      const colLeft = Math.min(...sorted.map((item) => item.box.left ?? item.box.x));
      const railX = snapBoard(colLeft - COMB_RAIL_OFFSET, zoom);
      const kids: CombKid[] = sorted.map((item) => {
        const left = item.box.left ?? item.box.x;
        const midY = snapBoard(item.box.y + item.box.h / 2, zoom);
        return {
          id: item.id,
          left,
          top: item.box.y,
          midY,
          endX: left - PORT_GAP,
          portX: left - 1,
        };
      });
      const lastMidY = kids[kids.length - 1]!.midY;
      return { colIndex, railX, kids, lastMidY, topR: ELBOW, armR: ELBOW };
    });

  const middleCol = cols.find((col) => Math.abs(col.railX - trunkX) < 1);
  const leftCols = cols.filter((col) => col.railX <= trunkX - 1);
  const rightCols = cols.filter((col) => col.railX >= trunkX + 1);
  const sideCols = [...leftCols, ...rightCols];

  const gaps = sideCols.map((col) => Math.abs(col.railX - trunkX));
  const nearest = gaps.length > 0 ? Math.min(...gaps) : ELBOW * 2;
  const rTop = Math.max(
    1,
    Math.min(ELBOW, Math.max((busY - y0) / 2, 1), Math.max((topY - busY) / 2, 1), nearest / 2),
  );

  for (const col of cols) {
    col.topR =
      col === middleCol
        ? 0
        : Math.max(
            1,
            Math.min(
              ELBOW,
              Math.max(1, topY - busY),
              Math.max(1, Math.abs(col.railX - trunkX) - rTop - 1),
            ),
          );
    const firstMidY = col.kids[0]!.midY;
    const minVerticalRoom = Math.max(1, (firstMidY - (busY + col.topR)) / 2);
    col.armR = Math.max(1, Math.min(ELBOW, COMB_RAIL_OFFSET - PORT_GAP - 1, minVerticalRoom));
  }

  /** Добавляет горизонтальные отводы, порты и маршруты вспышки для карточек одной колонки. */
  const emitColumnArms = (
    col: CombColumn,
    prefixPath: string,
    prefixStartY: number,
    prefixLength: number,
  ) => {
    for (const kid of col.kids) {
      const r = col.armR;
      const armD = `M ${col.railX} ${kid.midY - r} Q ${col.railX} ${kid.midY} ${col.railX + r} ${kid.midY} H ${kid.endX}`;
      segments.push({ key: `comb-arm-${kid.id}`, d: armD });
      ports.push({ key: `port-${kid.id}`, x: kid.portX, y: kid.midY });

      const vLen = Math.max(0, kid.midY - r - prefixStartY);
      const hLen = Math.max(0, kid.endX - (col.railX + r));
      const routeD = `${prefixPath} V ${kid.midY - r} Q ${col.railX} ${kid.midY} ${col.railX + r} ${kid.midY} H ${kid.endX}`;
      routes.push({
        parent: parentId,
        child: kid.id,
        d: routeD,
        length: prefixLength + vLen + elbowLength(r) + hLen,
      });
    }
  };

  // Единственная колонка точно под стволом — одна вертикальная шина без верхней перекладины.
  if (cols.length === 1 && middleCol) {
    segments.push({
      key: `trunk-${parentId}`,
      d: `M ${trunkX} ${y0} V ${middleCol.lastMidY - middleCol.armR}`,
    });
    emitColumnArms(middleCol, `M ${trunkX} ${y0}`, y0, 0);
    return { segments, ports, routes };
  }

  const merge = leftCols.length > 0 && rightCols.length > 0;
  const mergeY = busY - rTop;

  if (merge) {
    segments.push({
      key: `trunk-${parentId}`,
      d: `M ${trunkX} ${y0} V ${middleCol ? middleCol.lastMidY - middleCol.armR : mergeY}`,
    });
    if (middleCol) {
      emitColumnArms(middleCol, `M ${trunkX} ${y0}`, y0, 0);
    }

    const leftStart = Math.min(...leftCols.map((col) => col.railX + col.topR));
    segments.push({
      key: `bus-left-${parentId}`,
      d: `M ${leftStart} ${busY} H ${trunkX - rTop} Q ${trunkX} ${busY} ${trunkX} ${mergeY}`,
    });

    const rightEnd = Math.max(...rightCols.map((col) => col.railX - col.topR));
    segments.push({
      key: `bus-right-${parentId}`,
      d: `M ${trunkX} ${mergeY} Q ${trunkX} ${busY} ${trunkX + rTop} ${busY} H ${rightEnd}`,
    });

    for (const col of sideCols) {
      const fromLeft = col.railX > trunkX;
      const anchor = col.railX + (fromLeft ? -col.topR : col.topR);
      const dipX = trunkX + (fromLeft ? rTop : -rTop);
      segments.push({
        key: `comb-rail-${parentId}-${col.colIndex}`,
        d: `M ${anchor} ${busY} Q ${col.railX} ${busY} ${col.railX} ${busY + col.topR} V ${col.lastMidY - col.armR}`,
      });
      const prefixD = `M ${trunkX} ${y0} V ${mergeY} Q ${trunkX} ${busY} ${dipX} ${busY} H ${anchor} Q ${col.railX} ${busY} ${col.railX} ${busY + col.topR}`;
      const prefixLen =
        Math.abs(mergeY - y0) + elbowLength(rTop) + Math.abs(anchor - dipX) + elbowLength(col.topR);
      emitColumnArms(col, prefixD, busY + col.topR, prefixLen);
    }
    return { segments, ports, routes };
  }

  // Все боковые колонки с одной стороны от ствола — один поворот в шину.
  const busOnLeft = leftCols.length > 0;
  const cornerX = trunkX + (busOnLeft ? -rTop : rTop);
  if (middleCol) {
    segments.push({
      key: `trunk-${parentId}`,
      d: `M ${trunkX} ${y0} V ${middleCol.lastMidY - middleCol.armR}`,
    });
    segments.push({
      key: `bus-corner-${parentId}`,
      d: `M ${cornerX} ${busY} Q ${trunkX} ${busY} ${trunkX} ${busY - rTop}`,
    });
    emitColumnArms(middleCol, `M ${trunkX} ${y0}`, y0, 0);
  } else {
    segments.push({
      key: `trunk-${parentId}`,
      d: `M ${cornerX} ${busY} Q ${trunkX} ${busY} ${trunkX} ${busY - rTop} L ${trunkX} ${y0}`,
    });
  }

  const anchors = sideCols.map((col) => col.railX + (col.railX > trunkX ? -col.topR : col.topR));
  segments.push({
    key: `bus-${parentId}`,
    d: `M ${Math.min(...anchors, cornerX)} ${busY} H ${Math.max(...anchors, cornerX)}`,
  });

  for (const col of sideCols) {
    const fromLeft = col.railX > trunkX;
    const anchor = col.railX + (fromLeft ? -col.topR : col.topR);
    segments.push({
      key: `comb-rail-${parentId}-${col.colIndex}`,
      d: `M ${anchor} ${busY} Q ${col.railX} ${busY} ${col.railX} ${busY + col.topR} V ${col.lastMidY - col.armR}`,
    });
    const prefixD = `M ${trunkX} ${y0} V ${busY - rTop} Q ${trunkX} ${busY} ${cornerX} ${busY} H ${anchor} Q ${col.railX} ${busY} ${col.railX} ${busY + col.topR}`;
    const prefixLen =
      Math.abs(busY - rTop - y0) +
      elbowLength(rTop) +
      Math.abs(anchor - cornerX) +
      elbowLength(col.topR);
    emitColumnArms(col, prefixD, busY + col.topR, prefixLen);
  }

  return { segments, ports, routes };
}

/**
 * Выводной префикс ствола для раскрытого узла внутри колоночной гребёнки (#1483):
 * - `corridor` (не последний в колонке): выходит из нижней грани карточки в центр
 *   межстрочного зазора, уходит вправо в свободный коридор между колонками и
 *   спускается в полосу ниже всей гребёнки;
 * - `straight` (последний узел более короткой колонки): спускается прямой вертикалью
 *   до `entryY` в полосе `mt-20` ниже всей гребёнки, чтобы горизонтальная шина
 *   дочернего уровня не пересекала карточки более длинных соседних колонок.
 */
export function buildCombEscapePrefix(
  parentId: string,
  from: TreeBox,
  childrenTopY: number,
  zoom: number,
  mode: 'corridor' | 'straight' = 'corridor',
): { segment: EdgeSegment; virtualFrom: TreeBox; prefixD: string; prefixLength: number } | null {
  const y0 = from.y + from.h;
  const entryY = snapBoard(childrenTopY - ESCAPE_ENTRY_ABOVE_KIDS, zoom);
  const trunkX = snapBoard(from.x, zoom);

  if (mode === 'straight') {
    if (entryY <= y0 + ELBOW) return null;
    const prefixD = `M ${trunkX} ${y0} V ${entryY}`;
    const prefixLength = Math.abs(entryY - y0);
    return {
      segment: { key: `escape-${parentId}`, d: prefixD },
      virtualFrom: { x: trunkX, y: entryY, h: 0, left: trunkX, right: trunkX },
      prefixD,
      prefixLength,
    };
  }

  const gapY = snapBoard(y0 + ESCAPE_GAP_OFFSET, zoom);
  if (entryY <= gapY + ELBOW) return null;

  const rightEdge = from.right ?? from.x;
  const corridorX = snapBoard(rightEdge + COMB_CORRIDOR_OFFSET, zoom);
  if (corridorX <= trunkX + ESCAPE_TURN_R + ELBOW) return null;

  const r1 = Math.max(1, Math.min(ESCAPE_TURN_R, (gapY - y0) / 2));
  const r2 = Math.max(1, Math.min(ELBOW, (entryY - gapY) / 2, (corridorX - trunkX - r1) / 2));
  const prefixD = [
    `M ${trunkX} ${y0}`,
    `V ${gapY - r1}`,
    `Q ${trunkX} ${gapY} ${trunkX + r1} ${gapY}`,
    `H ${corridorX - r2}`,
    `Q ${corridorX} ${gapY} ${corridorX} ${gapY + r2}`,
    `V ${entryY}`,
  ].join(' ');
  const prefixLength =
    Math.abs(gapY - r1 - y0) +
    elbowLength(r1) +
    Math.abs(corridorX - r2 - (trunkX + r1)) +
    elbowLength(r2) +
    Math.abs(entryY - (gapY + r2));

  return {
    segment: { key: `escape-${parentId}`, d: prefixD },
    virtualFrom: { x: corridorX, y: entryY, h: 0, left: corridorX, right: corridorX },
    prefixD,
    prefixLength,
  };
}
