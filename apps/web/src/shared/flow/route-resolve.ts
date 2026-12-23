import type {
  FlowHandleId,
  WorkflowDraftDocument,
  WorkflowLayout,
  WorkflowLayoutTransition,
} from '@nodus/contracts';
import { flowHandleIdSchema } from '@nodus/contracts';

import {
  assignHandles,
  autoSides,
  handleSide,
  type FlowBox,
  type HandleEdgeInput,
} from './flow-handles.js';
import type { FlowPt } from './edge-geometry.js';
import { ROUTE_GEOMETRY, resolvePositions, type FlowPosition } from './route-layout.js';
import { edgePath, labelBoxAt, labelCost, labelWidth, placeLabel } from './route-labels.js';
import { U_BASE, edgeSpread, type RouteLoop } from './route-loops.js';

export { U_BASE } from './route-loops.js';

/**
 * Разрешение раскладки маршрута (#378 ред. 2, ADR-0022) — чистые функции:
 * где стоит каждый статус и метка «Любой статус», к каким точкам подключена
 * каждая стрелка, как разнесены обходы. Сохранённое в `document.layout` —
 * закон, остальное — авторасстановка. `frozenLayout` превращает видимую
 * картинку в полную раскладку: редактор фиксирует её первой же правкой, чтобы
 * дальше двигалось только то, что двигает пользователь.
 */

const ANY_PREFIX = 'any:';
/** Префикс id ребра условной ветки старта на холсте (#1808 Р10). */
export const START_BRANCH_EDGE_PREFIX = 'start-branch:';

export const anyNodeId = (transitionId: string): string => `${ANY_PREFIX}${transitionId}`;

/** id ребра условной ветки старта на холсте. */
export const startBranchEdgeId = (branchId: string): string =>
  `${START_BRANCH_EDGE_PREFIX}${branchId}`;

/** id ветки старта по id ребра холста (`null` — не ветка старта). */
export function startBranchIdOfEdge(edgeId: string): string | null {
  return edgeId.startsWith(START_BRANCH_EDGE_PREFIX)
    ? edgeId.slice(START_BRANCH_EDGE_PREFIX.length)
    : null;
}

/** id кнопки по узлу метки «Любой статус» (null — не метка). */
export function transitionOfAnyNode(nodeId: string): string | null {
  return nodeId.startsWith(ANY_PREFIX) ? nodeId.slice(ANY_PREFIX.length) : null;
}

const EMPTY_LAYOUT: WorkflowLayout = { stages: {}, transitions: {} };

export interface ResolvedRoute {
  layout: WorkflowLayout;
  /** Позиции статусов. */
  positions: Map<string, FlowPosition>;
  /** Места меток «Любой статус» по id кнопки. */
  anchors: Map<string, FlowPosition>;
  /** Рёбра: источник (статус или метка), цель, сохранённые точки. */
  inputs: HandleEdgeInput[];
  handles: Map<string, { sourceHandle: string; targetHandle: string }>;
  /** Разнос: глубина U-обхода и сдвиг излома параллельных. */
  spread: Map<string, { offset: number; shift: number }>;
  /** Геометрия U-обходов (вход и выход с одной стороны). */
  loops: Map<string, RouteLoop>;
  /** Отпечаток концов стрелки: боксы и точки (сдвинулась ли стрелка). */
  ends: Map<string, string>;
  /** Пути стрелок (как их рисует холст) — для подписей. */
  paths: Map<string, FlowPt[]>;
  /** Узлы холста — статусы, метки, «Создание задачи» (препятствия подписей). */
  nodeBoxes: FlowBox[];
  /** Доля пути подписи каждой кнопки с названием. */
  labels: Map<string, number>;
  /** Бокс узла «Создание» (ручная позиция `layout.start` или авто слева от начального статуса). */
  startBox: FlowBox | null;
  /** Точки подключения условных веток старта (`branchId → handles`). */
  branchHandles: Map<string, { sourceHandle: string; targetHandle: string }>;
  /** Разнос рёбер веток старта (`branchId → offset/shift`). */
  branchSpread: Map<string, { offset: number; shift: number }>;
  /** Доля пути подписи каждой условной ветки старта (`branchId → t`). */
  branchLabels: Map<string, number>;
}

/** Проверяет, перекрывает ли какой-либо другой статус прямой горизонтальный коридор от старта к цели. */
function hasObstacleBetween(
  startBox: FlowBox,
  target: FlowBox,
  targetId: string,
  boxes: ReadonlyMap<string, FlowBox>,
): boolean {
  const minX = Math.min(startBox.x + startBox.w, target.x);
  const maxX = Math.max(startBox.x + startBox.w, target.x);
  const minY = Math.min(startBox.y, target.y) - 8;
  const maxY = Math.max(startBox.y + startBox.h, target.y + target.h) + 8;
  for (const [id, box] of boxes) {
    if (id === targetId || transitionOfAnyNode(id) !== null) continue;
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
): number {
  const CLEARANCE = 32;
  const minX = Math.min(startBox.x + startBox.w, target.x) - 12;
  const maxX = Math.max(startBox.x + startBox.w, target.x + target.w) + 12;
  let required = baseOffset;
  // Повторяем проход, пока сдвиг коридора цепляет следующую карточку (если их поставили стопкой).
  for (let pass = 0; pass < boxes.size; pass += 1) {
    let raised = false;
    for (const [id, box] of boxes) {
      if (id === targetId || transitionOfAnyNode(id) !== null) continue;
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
): FlowHandleId {
  if (blockedDirectly) {
    const topOffset = computeBranchDetourOffset(startBox, target, targetId, 't', boxes, baseOffset);
    const bottomOffset = computeBranchDetourOffset(
      startBox,
      target,
      targetId,
      'b',
      boxes,
      baseOffset,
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

export function resolveRoute(
  doc: WorkflowDraftDocument,
  options: { yieldLabels?: ReadonlySet<string> } = {},
): ResolvedRoute {
  const layout = doc.layout ?? EMPTY_LAYOUT;
  const { stageWidth: W, stageHeight: H, anyWidth, anyHeight } = ROUTE_GEOMETRY;
  const positions = resolvePositions(doc.stages, doc.transitions, layout.stages);
  const boxes = new Map<string, FlowBox>();
  for (const [id, p] of positions) boxes.set(id, { ...p, w: W, h: H });

  // Метки «Любой статус»: по умолчанию строго над целью (стрелка — прямая вертикаль), стопкой; место,
  // куда метку перетащили, — сохранённое.
  const inputs: HandleEdgeInput[] = [];
  const anchors = new Map<string, FlowPosition>();
  const anyPerTarget = new Map<string, number>();
  for (const t of doc.transitions) {
    const saved = layout.transitions[t.id];
    if (t.fromStageId !== null) {
      inputs.push({
        id: t.id,
        source: t.fromStageId,
        target: t.toStageId,
        sourceHandle: saved?.sourceHandle,
        targetHandle: saved?.targetHandle,
      });
      continue;
    }
    const target = boxes.get(t.toStageId);
    if (!target) continue;
    const index = anyPerTarget.get(t.toStageId) ?? 0;
    anyPerTarget.set(t.toStageId, index + 1);
    const anchor = saved?.anchor ?? {
      x: target.x + (W - anyWidth) / 2,
      y: target.y - 72 - index * (anyHeight + 8),
    };
    const pill = { ...anchor, w: anyWidth, h: anyHeight };
    const [side] = autoSides(pill, target);
    anchors.set(t.id, anchor);
    inputs.push({
      id: t.id,
      source: anyNodeId(t.id),
      target: t.toStageId,
      sourceHandle: `${side}2`,
      targetHandle: saved?.targetHandle,
    });
    boxes.set(anyNodeId(t.id), pill);
  }

  // Препятствия для «прямого коридора» — только статусы (метка не ломает
  // стороны чужих стрелок).
  const handles = assignHandles(inputs, boxes, (id) => transitionOfAnyNode(id) === null);
  const { spread, loops } = edgeSpread(
    inputs,
    handles,
    boxes,
    (id) => layout.transitions[id]?.offset,
    (id) => layout.transitions[id]?.shift,
  );
  const ends = new Map<string, string>();
  const paths = new Map<string, FlowPt[]>();
  for (const input of inputs) {
    const h = handles.get(input.id);
    const a = boxes.get(input.source);
    const b = boxes.get(input.target);
    if (!h || !a || !b) continue;
    ends.set(input.id, `${a.x},${a.y},${h.sourceHandle}|${b.x},${b.y},${h.targetHandle}`);
    const s = spread.get(input.id) ?? { offset: U_BASE, shift: 0 };
    const waypoints = layout.transitions[input.id]?.waypoints;
    paths.set(input.id, edgePath(a, h.sourceHandle, b, h.targetHandle, { ...s, waypoints }));
  }

  // Подписи: сохранённое место держится, пока свободно (сначала — подписи
  // вне `yieldLabels`: уступают те, чьи стрелки сейчас сдвинули); занятое
  // (на подпись положили статус, чужая подпись встала раньше) и новые —
  // ближайшее свободное место своей стрелки. Наездов нет никогда.
  const initial = doc.stages.find((s) => s.isInitial);
  const branches = doc.startBranches ?? [];
  const startBox =
    initial && positions.has(initial.id)
      ? layout.start
        ? {
            x: layout.start.x,
            y: layout.start.y,
            w: ROUTE_GEOMETRY.startWidth,
            h: ROUTE_GEOMETRY.startHeight,
          }
        : startBoxOf(positions.get(initial.id)!, branches.length > 0)
      : null;
  const nodeBoxes = [...boxes.values()];
  if (startBox) nodeBoxes.push(startBox);
  const labels = new Map<string, number>();
  const taken: FlowBox[] = [...nodeBoxes];
  const named = doc.transitions.filter((t) => t.name !== '' && paths.has(t.id));
  const yieldLabels = options.yieldLabels;
  const ordered = yieldLabels
    ? [
        ...named.filter((t) => !yieldLabels.has(t.id)),
        ...named.filter((t) => yieldLabels.has(t.id)),
      ]
    : named;
  const pending: typeof named = [];
  for (const t of ordered) {
    const saved = layout.transitions[t.id]?.labelT;
    const box =
      saved === undefined ? null : labelBoxAt(paths.get(t.id)!, saved, labelWidth(t.name));
    if (saved !== undefined && box && labelCost(box, taken) === 0) {
      labels.set(t.id, saved);
      taken.push(box);
    } else pending.push(t);
  }
  for (const t of pending) {
    const points = paths.get(t.id)!;
    const width = labelWidth(t.name);
    const at = placeLabel(points, width, taken, layout.transitions[t.id]?.labelT);
    labels.set(t.id, at);
    taken.push(labelBoxAt(points, at, width));
  }

  // Условные ветки старта (#1808 Р10): геометрия и подписи без наезда на узлы и чужие чипы.
  const branchHandles = new Map<string, { sourceHandle: string; targetHandle: string }>();
  const branchSpread = new Map<string, { offset: number; shift: number }>();
  const branchLabels = new Map<string, number>();
  if (startBox && branches.length > 0) {
    const usedByStage = new Map<string, Set<string>>();
    const branchCountByStage = new Map<string, number>();
    let detourIndex = 0;
    for (const branch of branches) {
      const target = boxes.get(branch.toStageId);
      if (!target) continue;
      const saved = layout.startBranches?.[branch.id];
      const used = usedByStage.get(branch.toStageId) ?? new Set<string>();
      usedByStage.set(branch.toStageId, used);
      const blocked = hasObstacleBetween(startBox, target, branch.toStageId, boxes);
      const baseDetour = blocked ? 40 + Math.floor(detourIndex / 2) * 32 : U_BASE;
      const targetHandle =
        saved?.targetHandle ??
        pickBranchTargetHandle(
          startBox,
          target,
          branch.toStageId,
          boxes,
          branch.toStageId === initial?.id,
          blocked,
          used,
          detourIndex,
          baseDetour,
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
  }

  return {
    layout,
    positions,
    anchors,
    inputs,
    handles,
    spread,
    loops,
    ends,
    paths,
    nodeBoxes,
    labels,
    startBox,
    branchHandles,
    branchSpread,
    branchLabels,
  };
}

function asHandle(id: string | undefined): FlowHandleId | undefined {
  const parsed = flowHandleIdSchema.safeParse(id);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Полная раскладка ровно той картинки, что сейчас на холсте: позиции всех
 * статусов, точки всех стрелок (у кнопки «из любого» — только цель), глубины
 * обходов и места подписей на стрелках. Место метки «Любой статус» не
 * фиксируется — она следует за своим статусом.
 */
export function frozenLayout(doc: WorkflowDraftDocument): WorkflowLayout {
  const route = resolveRoute(doc);
  const stages: WorkflowLayout['stages'] = {};
  for (const [id, p] of route.positions) stages[id] = { x: Math.round(p.x), y: Math.round(p.y) };
  const transitions: WorkflowLayout['transitions'] = { ...route.layout.transitions };
  for (const t of doc.transitions) {
    const h = route.handles.get(t.id);
    if (!h) continue;
    const entry: WorkflowLayoutTransition = { ...transitions[t.id] };
    if (t.fromStageId !== null) entry.sourceHandle ??= asHandle(h.sourceHandle);
    entry.targetHandle ??= asHandle(h.targetHandle);
    if (route.loops.has(t.id)) entry.offset ??= route.spread.get(t.id)?.offset;
    const label = route.labels.get(t.id);
    if (label !== undefined) entry.labelT ??= label;
    transitions[t.id] = entry;
  }
  const startBranches: Record<string, WorkflowLayoutTransition> = {};
  for (const branch of doc.startBranches ?? []) {
    const h = route.branchHandles.get(branch.id);
    if (!h) continue;
    const entry: WorkflowLayoutTransition = { ...route.layout.startBranches?.[branch.id] };
    entry.targetHandle ??= asHandle(h.targetHandle);
    const label = route.branchLabels.get(branch.id);
    if (label !== undefined) entry.labelT ??= label;
    startBranches[branch.id] = entry;
  }
  return {
    stages,
    transitions,
    ...(route.layout.start ? { start: route.layout.start } : {}),
    ...(Object.keys(startBranches).length > 0 ? { startBranches } : {}),
  };
}

/** Видимая картинка уже полностью зафиксирована в раскладке? */
export function isLayoutComplete(doc: WorkflowDraftDocument): boolean {
  const layout = doc.layout ?? EMPTY_LAYOUT;
  const branchesComplete = (doc.startBranches ?? []).every((branch) => {
    const entry = layout.startBranches?.[branch.id];
    if (entry?.targetHandle === undefined) return false;
    if (branch.name.trim() !== '' && entry.labelT === undefined) return false;
    return true;
  });
  return (
    branchesComplete &&
    doc.stages.every((s) => layout.stages[s.id] !== undefined) &&
    doc.transitions.every((t) => {
      const entry = layout.transitions[t.id];
      if (entry?.targetHandle === undefined) return false;
      if (t.name !== '' && entry.labelT === undefined) return false;
      if (t.fromStageId === null) return true;
      if (entry.sourceHandle === undefined) return false;
      // U-обход (вход и выход с одной стороны) — ещё и с глубиной.
      const loop = handleSide(entry.sourceHandle) === handleSide(entry.targetHandle);
      return !loop || entry.offset !== undefined;
    })
  );
}
