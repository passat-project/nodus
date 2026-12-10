import type { AriaLabelConfig, Node } from '@xyflow/react';
import { ui } from '@nodus/contracts';

import type { FlowBox } from './flow-handles.js';

/** Подписи доступности React Flow — по-русски (I15). */
export const FLOW_CANVAS_ARIA: Partial<AriaLabelConfig> = {
  'node.a11yDescription.default': ui.automation.canvasNodeHint,
  'node.a11yDescription.keyboardDisabled': ui.automation.canvasNodeHint,
  'node.a11yDescription.ariaLiveMessage': ({ x, y }) =>
    `${ui.automation.canvasNodeMoved}: ${Math.round(x)}, ${Math.round(y)}`,
  'edge.a11yDescription.default': ui.automation.canvasEdgeHint,
  'controls.ariaLabel': ui.automation.canvasControls,
  'controls.zoomIn.ariaLabel': ui.automation.zoomIn,
  'controls.zoomOut.ariaLabel': ui.automation.zoomOut,
  'controls.fitView.ariaLabel': ui.automation.fitView,
  'handle.ariaLabel': ui.automation.canvasHandle,
};

/**
 * Направляющие выравнивания (как в Figma/Miro): перетаскиваемый узел
 * примагничивается к краям и центрам соседних узлов, когда до линии ближе
 * порога; совпавшие линии рисуются пунктиром на всю высоту/ширину
 * выровненных узлов. Чистая функция: холст подставляет порог в единицах
 * холста (экранный порог / масштаб).
 */

export interface SnapGuide {
  /** Вертикаль x = at или горизонталь y = at. */
  orientation: 'v' | 'h';
  at: number;
  from: number;
  to: number;
}

export interface SnapResult {
  x: number;
  y: number;
  guides: SnapGuide[];
}

const lines = (start: number, size: number) => [start, start + size / 2, start + size];

/** Лучшее совпадение по оси: сдвиг узла и координата линии. */
function bestAxis(
  own: number[],
  others: readonly FlowBox[],
  pick: (b: FlowBox) => number[],
  threshold: number,
): { delta: number; at: number } | null {
  let best: { delta: number; at: number } | null = null;
  for (const other of others) {
    for (const target of pick(other)) {
      for (const line of own) {
        const delta = target - line;
        if (Math.abs(delta) <= threshold && (!best || Math.abs(delta) < Math.abs(best.delta))) {
          best = { delta, at: target };
        }
      }
    }
  }
  return best;
}

const EPS = 0.5;

export function snapToGuides(
  box: FlowBox,
  others: readonly FlowBox[],
  threshold: number,
): SnapResult {
  const vx = bestAxis(lines(box.x, box.w), others, (b) => lines(b.x, b.w), threshold);
  const hy = bestAxis(lines(box.y, box.h), others, (b) => lines(b.y, b.h), threshold);
  const x = box.x + (vx?.delta ?? 0);
  const y = box.y + (hy?.delta ?? 0);
  const guides: SnapGuide[] = [];
  if (vx) {
    const aligned = others.filter((b) => lines(b.x, b.w).some((l) => Math.abs(l - vx.at) < EPS));
    guides.push({
      orientation: 'v',
      at: vx.at,
      from: Math.min(y, ...aligned.map((b) => b.y)),
      to: Math.max(y + box.h, ...aligned.map((b) => b.y + b.h)),
    });
  }
  if (hy) {
    const aligned = others.filter((b) => lines(b.y, b.h).some((l) => Math.abs(l - hy.at) < EPS));
    guides.push({
      orientation: 'h',
      at: hy.at,
      from: Math.min(x, ...aligned.map((b) => b.x)),
      to: Math.max(x + box.w, ...aligned.map((b) => b.x + b.w)),
    });
  }
  return { x, y, guides };
}

/** Вычисляет абсолютное смещение родительской цепочки `parentId` на холсте. */
function parentOriginOf(
  node: Pick<Node, 'parentId'>,
  byId: ReadonlyMap<string, Node>,
): { x: number; y: number } {
  let x = 0;
  let y = 0;
  let parentId = node.parentId;
  const visited = new Set<string>();
  while (parentId && !visited.has(parentId)) {
    visited.add(parentId);
    const parent = byId.get(parentId);
    if (!parent) break;
    x += parent.position.x;
    y += parent.position.y;
    parentId = parent.parentId;
  }
  return { x, y };
}

/** Проверяет, является ли `candidate` потомком узла `ancestorId` по цепочке `parentId`. */
function isDescendantOf(
  candidate: Pick<Node, 'parentId'>,
  ancestorId: string,
  byId: ReadonlyMap<string, Node>,
): boolean {
  let parentId = candidate.parentId;
  const visited = new Set<string>();
  while (parentId && !visited.has(parentId)) {
    if (parentId === ancestorId) return true;
    visited.add(parentId);
    parentId = byId.get(parentId)?.parentId;
  }
  return false;
}

/**
 * Примагничивает перетаскиваемый узел к краям и центрам соседних узлов в ЕДИНЫХ
 * абсолютных координатах холста (учитывая `parentId` карточек внутри папок):
 * - исключает сам узел, группу перетаскиваемых, собственного родителя и своих детей;
 * - возвращает `guides` в абсолютных координатах холста (для `SnapGuideLines`),
 *   а итоговые `{ x, y }` — в локальной системе координат перетаскиваемого узла.
 */
export function snapDraggedNode(
  node: Node,
  nodes: readonly Node[],
  dragged: readonly Node[],
  threshold: number,
): SnapResult {
  const byId = new Map(nodes.map((n) => [n.id, n] as const));
  const draggedIds = new Set(dragged.map((d) => d.id));
  const sizeOf = (n: Node) => {
    const fallback = byId.get(n.id);
    return {
      w: n.measured?.width ?? n.width ?? fallback?.measured?.width ?? fallback?.width ?? 0,
      h: n.measured?.height ?? n.height ?? fallback?.measured?.height ?? fallback?.height ?? 0,
    };
  };

  const ownOrigin = parentOriginOf(node, byId);
  const ownSize = sizeOf(node);
  const ownAbsBox: FlowBox = {
    x: ownOrigin.x + node.position.x,
    y: ownOrigin.y + node.position.y,
    w: ownSize.w,
    h: ownSize.h,
  };

  const others: FlowBox[] =
    dragged.length > 1
      ? []
      : nodes
          .filter(
            (n) =>
              n.id !== node.id &&
              n.draggable !== false &&
              n.id !== node.parentId &&
              !draggedIds.has(n.id) &&
              !isDescendantOf(n, node.id, byId),
          )
          .map((n) => {
            const o = parentOriginOf(n, byId);
            const s = sizeOf(n);
            return { x: o.x + n.position.x, y: o.y + n.position.y, w: s.w, h: s.h };
          })
          .filter((b) => b.w > 0 && b.h > 0);

  const snappedAbs = snapToGuides(ownAbsBox, others, threshold);
  return {
    x: snappedAbs.x - ownOrigin.x,
    y: snappedAbs.y - ownOrigin.y,
    guides: snappedAbs.guides,
  };
}
