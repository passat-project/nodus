import type { FlowHandleId, WorkflowLayoutTransition, WorkflowStartBranch } from '@nodus/contracts';

import { autoSides, handleSide, type FlowBox } from './flow-handles.js';
import { edgePath, labelBoxAt, labelCost, labelWidth, placeLabel } from './route-labels.js';
import { ROUTE_GEOMETRY, type FlowPosition } from './route-layout.js';
import { U_BASE } from './route-loops.js';

/**
 * Геометрия и обход условных веток старта на холсте маршрута (#1808 Р10):
 * идентификаторы рёбер старта, расчёт бокса узла «Создание», определение препятствий,
 * подбор обходных портов и размещение чипов подписей без наездов.
 */

/** Префикс id ребра условной ветки старта на холсте (#1808 Р10). */
export const START_BRANCH_EDGE_PREFIX = 'start-branch:';

/** id ребра условной ветки старта на холсте. */
export const startBranchEdgeId = (branchId: string): string =>
  `${START_BRANCH_EDGE_PREFIX}${branchId}`;

/** id ветки старта по id ребра холста (`null` — не ветка старта). */
export function startBranchIdOfEdge(edgeId: string): string | null {
  return edgeId.startsWith(START_BRANCH_EDGE_PREFIX)
    ? edgeId.slice(START_BRANCH_EDGE_PREFIX.length)
    : null;
}

/** Бокс старта «Создание задачи» у начального статуса (как в route-graph).
 *  При наличии условных веток старта увеличиваем зазор слева, чтобы чип «По умолчанию»
 *  не налезал на пилюлю «Создание» и карточку начального статуса (#1808 Р10). */
export function startBoxOf(initial: FlowPosition, hasBranches = false): FlowBox {
  const g = ROUTE_GEOMETRY;
  const gap = hasBranches ? g.startGap + 100 : g.startGap;
  return {
    x: initial.x - g.startWidth - gap,
    y: initial.y + (g.stageHeight - g.startHeight) / 2,
    w: g.startWidth,
    h: g.startHeight,
  };
}

/** Проверяет, перекрывает ли какой-либо другой статус прямой горизонтальный коридор от старта к цели. */
function hasObstacleBetween(
  startBox: FlowBox,
  target: FlowBox,
  targetId: string,
  boxes: ReadonlyMap<string, FlowBox>,
  isAnyNode: (id: string) => boolean,
): boolean {
  const minX = Math.min(startBox.x + startBox.w, target.x);
  const maxX = Math.max(startBox.x + startBox.w, target.x);
  const minY = Math.min(startBox.y, target.y) - 8;
  const maxY = Math.max(startBox.y + startBox.h, target.y + target.h) + 8;
  for (const [id, box] of boxes) {
    if (id === targetId || isAnyNode(id)) continue;
    const overlapsX = box.x + box.w > minX && box.x < maxX;
    const overlapsY = box.y + box.h > minY && box.y < maxY;
    if (overlapsX && overlapsY) return true;
  }
  return false;
}

/** Минимальный вертикальный вылет обходной стрелки ветки старта сверху или снизу,
 *  чтобы горизонтальный участок с чипом подписи гарантированно огибал все
 *  промежуточные статусы (включая перетащенные пользователем вверх/вниз). */
function computeBranchDetourOffset(
  startBox: FlowBox,
  target: FlowBox,
  targetId: string,
  side: 't' | 'b',
  boxes: ReadonlyMap<string, FlowBox>,
  baseOffset: number,
  isAnyNode: (id: string) => boolean,
): number {
  const CLEARANCE = 32;
  const minX = Math.min(startBox.x + startBox.w, target.x) - 12;
  const maxX = Math.max(startBox.x + startBox.w, target.x + target.w) + 12;
  let required = baseOffset;
  // Повторяем проход, пока сдвиг коридора цепляет следующую карточку (если их поставили стопкой).
  for (let pass = 0; pass < boxes.size; pass += 1) {
    let raised = false;
    for (const [id, box] of boxes) {
      if (id === targetId || isAnyNode(id)) continue;
      const overlapsX = box.x + box.w > minX && box.x < maxX;
      if (!overlapsX) continue;
      if (side === 't') {
        const corridorY = target.y - required;
        const hitsCorridor = box.y - CLEARANCE < corridorY && box.y + box.h + 8 > corridorY;
        if (hitsCorridor) {
          const next = Math.ceil(target.y - (box.y - CLEARANCE));
          if (next > required) {
            required = next;
            raised = true;
          }
        }
      } else {
        const corridorY = target.y + target.h + required;
        const hitsCorridor = box.y + box.h + CLEARANCE > corridorY && box.y - 8 < corridorY;
        if (hitsCorridor) {
          const next = Math.ceil(box.y + box.h + CLEARANCE - (target.y + target.h));
          if (next > required) {
            required = next;
            raised = true;
          }
        }
      }
    }
    if (!raised) break;
  }
  return required;
}

/** Выбор свободного порта цели для условной ветки старта без прохода сквозь промежуточные статусы. */
function pickBranchTargetHandle(
  startBox: FlowBox,
  target: FlowBox,
  targetId: string,
  boxes: ReadonlyMap<string, FlowBox>,
  isInitialTarget: boolean,
  blockedDirectly: boolean,
  usedSlots: Set<string>,
  branchIndex: number,
  baseOffset: number,
  isAnyNode: (id: string) => boolean,
): FlowHandleId {
  if (blockedDirectly) {
    const topOffset = computeBranchDetourOffset(
      startBox,
      target,
      targetId,
      't',
      boxes,
      baseOffset,
      isAnyNode,
    );
    const bottomOffset = computeBranchDetourOffset(
      startBox,
      target,
      targetId,
      'b',
      boxes,
      baseOffset,
      isAnyNode,
    );
    const preferTop = topOffset !== bottomOffset ? topOffset < bottomOffset : branchIndex % 2 === 0;
    const detour: readonly FlowHandleId[] = preferTop
      ? ['t2', 'b2', 't1', 'b1', 't3', 'b3']
      : ['b2', 't2', 'b1', 't1', 'b3', 't3'];
    const picked = detour.find((slot) => !usedSlots.has(slot)) ?? detour[0]!;
    usedSlots.add(picked);
    return picked;
  }
  const [, side] = autoSides(startBox, target);
  const candidates: readonly FlowHandleId[] =
    side === 'l'
      ? isInitialTarget
        ? ['l1', 'l3', 't2', 'b2', 'l2']
        : ['l2', 'l1', 'l3', 't2', 'b2']
      : side === 't'
        ? ['t2', 't1', 't3', 'l1', 'r1']
        : side === 'b'
          ? ['b2', 'b1', 'b3', 'l3', 'r3']
          : ['r2', 'r1', 'r3', 't2', 'b2'];
  const picked = candidates.find((slot) => !usedSlots.has(slot)) ?? candidates[0]!;
  usedSlots.add(picked);
  return picked;
}

/** Рассчитывает точки подключения, отступы обхода и позиции подписей условных веток старта. */
export function resolveStartBranches({
  branches,
  startBox,
  initialStageId,
  boxes,
  savedBranches,
  taken,
  isAnyNode,
}: {
  branches: readonly WorkflowStartBranch[];
  startBox: FlowBox | null;
  initialStageId: string | undefined;
  boxes: ReadonlyMap<string, FlowBox>;
  savedBranches: Readonly<Record<string, WorkflowLayoutTransition>> | undefined;
  taken: FlowBox[];
  isAnyNode: (id: string) => boolean;
}) {
  const branchHandles = new Map<string, { sourceHandle: string; targetHandle: string }>();
  const branchSpread = new Map<string, { offset: number; shift: number }>();
  const branchLabels = new Map<string, number>();

  if (!startBox || branches.length === 0) {
    return { branchHandles, branchSpread, branchLabels };
  }

  const usedByStage = new Map<string, Set<string>>();
  const branchCountByStage = new Map<string, number>();
  let detourIndex = 0;

  for (const branch of branches) {
    const target = boxes.get(branch.toStageId);
    if (!target) continue;
    const saved = savedBranches?.[branch.id];
    const used = usedByStage.get(branch.toStageId) ?? new Set<string>();
    usedByStage.set(branch.toStageId, used);
    const blocked = hasObstacleBetween(startBox, target, branch.toStageId, boxes, isAnyNode);
    const baseDetour = blocked ? 40 + Math.floor(detourIndex / 2) * 32 : U_BASE;
    const targetHandle =
      saved?.targetHandle ??
      pickBranchTargetHandle(
        startBox,
        target,
        branch.toStageId,
        boxes,
        branch.toStageId === initialStageId,
        blocked,
        used,
        detourIndex,
        baseDetour,
        isAnyNode,
      );
    used.add(targetHandle);
    branchHandles.set(branch.id, { sourceHandle: 'r', targetHandle });

    const peerIndex = branchCountByStage.get(branch.toStageId) ?? 0;
    branchCountByStage.set(branch.toStageId, peerIndex + 1);
    const targetSide = handleSide(targetHandle);
    const detourOffset =
      targetSide === 't' || targetSide === 'b'
        ? computeBranchDetourOffset(
            startBox,
            target,
            branch.toStageId,
            targetSide,
            boxes,
            baseDetour,
            isAnyNode,
          )
        : baseDetour;
    if (blocked) detourIndex += 1;
    const spreadEntry = {
      offset: saved?.offset ?? detourOffset,
      shift: saved?.shift ?? (blocked ? 0 : peerIndex * 18),
    };
    branchSpread.set(branch.id, spreadEntry);

    if (branch.name.trim() !== '') {
      const points = edgePath(startBox, 'r', target, targetHandle, {
        ...spreadEntry,
        waypoints: saved?.waypoints,
      });
      const width = labelWidth(branch.name) + (branch.formMode === 'custom' ? 76 : 0);
      const savedT = saved?.labelT;
      const savedBox = savedT === undefined ? null : labelBoxAt(points, savedT, width);
      const at =
        savedT !== undefined && savedBox && labelCost(savedBox, taken) === 0
          ? savedT
          : placeLabel(points, width, taken, savedT);
      branchLabels.set(branch.id, at);
      taken.push(labelBoxAt(points, at, width));
    }
  }

  return { branchHandles, branchSpread, branchLabels };
}
