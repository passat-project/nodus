import type { Edge, Node } from '@xyflow/react';
import {
  isFinalState,
  ui,
  type FlowPoint,
  type ProcessCategory,
  type WorkflowDraftDocument,
} from '@nodus/contracts';

import type { AnyFlowNode } from './any-node.js';
import { ARROW_MARKER, ARROW_MARKER_SELECTED } from './flow-markers.js';
import { U_BASE, anyNodeId, resolveRoute, startBranchEdgeId } from './route-resolve.js';
import type { StartFlowNode } from './start-node.js';
import type { StatusFlowNode } from './status-node.js';
import type { TransitionFlowEdge } from './transition-edge.js';

export {
  START_BRANCH_EDGE_PREFIX,
  anyNodeId,
  startBranchEdgeId,
  startBranchIdOfEdge,
  transitionOfAnyNode,
} from './route-resolve.js';

/**
 * Сборка графа холста из документа маршрута (#378 ред. 2, ADR-0022):
 * раскладка — `resolveRoute` (общая расстановка документа, иначе авто),
 * здесь — узлы и рёбра React Flow: статусы с кружками точек подключения,
 * метки «Любой статус» со стрелкой в статус, старт на линии начального
 * статуса. Чистая: редактор и «Схема маршрута» получают одинаковый результат.
 */

export const START_NODE_ID = 'route-start';
export const START_EDGE_ID = 'route-start-edge';
const START_TARGET = 'l2';

export interface RouteGraphOptions {
  readOnly: boolean;
  /** Категория маршрута: перетаскивание старта и ветки старта доступны только для задач (#1808 Р10). */
  category?: ProcessCategory;
  /** Бейдж проблемы на статусе (id статуса). */
  problemStageIds?: ReadonlySet<string>;
  /** Подсветка текущего статуса задачи («Схема маршрута»). */
  currentStageId?: string | null;
  /** Кнопки, доступные текущему пользователю (выделены в «Схеме маршрута»). */
  highlightedTransitionIds?: ReadonlySet<string>;
  /** Счётчики задач по статусам (редактор). */
  stageEntityCounts?: Readonly<Record<string, number>>;
  /** Выделение редактора (кольцо узла, подсветка стрелки и её подписи);
   *  `start` / `start_branch` — узел старта и условные ветки старта (#1808 Р10). */
  selection?: {
    kind: 'stage' | 'transition' | 'action' | 'creation' | 'start' | 'start_branch';
    id: string;
  } | null;
  onSelectTransition?: (id: string) => void;
  /** Выбор условной ветки старта по клику на чип подписи (#1808 Р10). */
  onSelectStartBranch?: (branchId: string) => void;
  /** Подпись перетащили вдоль стрелки (только редактор). */
  onLabelT?: (transitionId: string, t: number) => void;
  /** Подпись ветки старта перетащили вдоль стрелки (#1808 Р10). */
  onStartBranchLabelT?: (branchId: string, t: number) => void;
  /** Свободный участок стрелки отодвинули (только редактор). */
  onBend?: (transitionId: string, param: 'shift' | 'offset', value: number | null) => void;
  /** Ручные изломы ломаной обновлены (`null` — сброс в авто, #1378). */
  onWaypoints?: (transitionId: string, waypoints: FlowPoint[] | null) => void;
  /** Ручные изломы ветки старта обновлены (`null` — сброс в авто, #1808 Р10). */
  onStartBranchWaypoints?: (branchId: string, waypoints: FlowPoint[] | null) => void;
  /** ПКМ по чипу подписи стрелки открывает меню выбора режима отображения (#1389). */
  onEdgeContextMenu?: (transitionId: string, event: React.MouseEvent) => void;
  /** ПКМ по чипу подписи ветки старта открывает меню режима отображения линии (#1808 Р10). */
  onStartBranchContextMenu?: (branchId: string, event: React.MouseEvent) => void;
}

export function buildRouteGraph(
  doc: WorkflowDraftDocument,
  options: RouteGraphOptions,
): { nodes: Node[]; edges: Edge[] } {
  const route = resolveRoute(doc);
  const readOnly = options.readOnly;
  const isSelected = (kind: 'stage' | 'transition', id: string) =>
    options.selection?.kind === kind && options.selection.id === id;
  const initial = doc.stages.find((s) => s.isInitial);

  // Действия (#633) — у статуса на холсте только бейдж со счётчиком:
  // статус они не меняют, стрелки у них нет. Действия «в любом статусе»
  // доступны и здесь — считаем их вместе со своими (свои первыми).
  const actions = [...(doc.actions ?? [])].sort(
    (a, b) => Number(a.stageId === null) - Number(b.stageId === null) || a.sortOrder - b.sortOrder,
  );
  const stageActionList = (stage: { id: string; systemState: string }) =>
    actions
      .filter((a) =>
        a.stageId === null
          ? // «В любом статусе» не работает в завершённых и отменённых
            // (решение 16.11) — бейдж на закрытом узле их не считает.
            !isFinalState(stage.systemState)
          : a.stageId === stage.id,
      )
      .map((a) => ({ id: a.id, name: a.name }));
  const selectedAction =
    options.selection?.kind === 'action'
      ? (actions.find((a) => a.id === options.selection!.id) ?? null)
      : null;
  const selectedActionStageId = selectedAction?.stageId ?? null;
  // Действие «в любом статусе» видно на каждом узле — его бейдж подсвечиваем
  // везде, но кольцо узла не ставим (статуса у действия нет).
  const selectedAnyAction = selectedAction !== null && selectedAction.stageId === null;

  // Занятые точки подключения статусов — кружки, к которым приходят стрелки.
  const ports = new Map<string, Set<string>>();
  const markPort = (nodeId: string, handle: string) =>
    ports.set(nodeId, (ports.get(nodeId) ?? new Set()).add(handle));
  for (const input of route.inputs) {
    const h = route.handles.get(input.id);
    if (!h) continue;
    markPort(input.source, h.sourceHandle);
    markPort(input.target, h.targetHandle);
  }
  const branches = doc.startBranches ?? [];
  if (initial) markPort(initial.id, START_TARGET);
  for (const branch of branches) {
    const h = route.branchHandles.get(branch.id);
    if (h) markPort(branch.toStageId, h.targetHandle);
  }

  // Точки на концах выделенной стрелки — подсвечиваются на узлах.
  const selectedPorts = new Map<string, string[]>();
  const selectedInput =
    options.selection?.kind === 'transition'
      ? route.inputs.find((i) => i.id === options.selection!.id)
      : undefined;
  const selectedHandles = selectedInput ? route.handles.get(selectedInput.id) : undefined;
  if (selectedInput && selectedHandles) {
    selectedPorts.set(selectedInput.source, [selectedHandles.sourceHandle]);
    selectedPorts.set(selectedInput.target, [
      ...(selectedPorts.get(selectedInput.target) ?? []),
      selectedHandles.targetHandle,
    ]);
  }
  if (options.selection?.kind === 'start_branch') {
    const selectedBranch = branches.find((b) => b.id === options.selection!.id);
    const branchHandle = selectedBranch ? route.branchHandles.get(selectedBranch.id) : undefined;
    if (selectedBranch && branchHandle) {
      selectedPorts.set(selectedBranch.toStageId, [
        ...(selectedPorts.get(selectedBranch.toStageId) ?? []),
        branchHandle.targetHandle,
      ]);
    }
  }

  const nodes: Node[] = doc.stages.map(
    (stage) =>
      ({
        id: stage.id,
        type: 'status',
        position: route.positions.get(stage.id)!,
        selected: isSelected('stage', stage.id) || selectedActionStageId === stage.id,
        draggable: !readOnly,
        connectable: !readOnly,
        deletable: !readOnly,
        data: {
          name: stage.name,
          color: stage.color,
          systemState: stage.systemState,
          isInitial: stage.isInitial,
          outcome: stage.outcome,
          hasProblem: options.problemStageIds?.has(stage.id) ?? false,
          current: options.currentStageId === stage.id,
          readOnly,
          taskCount: options.stageEntityCounts?.[stage.id] ?? 0,
          actions: stageActionList(stage),
          selectedActionId:
            selectedActionStageId === stage.id || selectedAnyAction
              ? (selectedAction?.id ?? null)
              : null,
          ports: [...(ports.get(stage.id) ?? [])],
          selectedPorts: selectedPorts.get(stage.id) ?? [],
        },
      }) satisfies StatusFlowNode,
  );

  for (const [transitionId, anchor] of route.anchors) {
    const id = anyNodeId(transitionId);
    nodes.push({
      id,
      type: 'any',
      position: anchor,
      selected: isSelected('transition', transitionId),
      draggable: !readOnly,
      connectable: false,
      deletable: !readOnly,
      data: {
        transitionId,
        readOnly,
        port: [...(ports.get(id) ?? [])][0] ?? null,
        portSelected: selectedPorts.has(id),
      },
    } satisfies AnyFlowNode);
  }

  const byId = new Map(doc.transitions.map((t) => [t.id, t]));
  const edges: TransitionFlowEdge[] = [];
  for (const input of route.inputs) {
    const t = byId.get(input.id)!;
    const h = route.handles.get(t.id);
    if (!h) continue;
    const selected = isSelected('transition', t.id);
    const { offset, shift } = route.spread.get(t.id) ?? { offset: U_BASE, shift: 0 };
    edges.push({
      id: t.id,
      type: 'transition',
      source: input.source,
      target: t.toStageId,
      sourceHandle: h.sourceHandle,
      targetHandle: h.targetHandle,
      selected,
      deletable: !readOnly,
      reconnectable: readOnly ? false : t.fromStageId === null ? 'target' : true,
      markerEnd: selected ? ARROW_MARKER_SELECTED : ARROW_MARKER,
      data: {
        name: t.name,
        display: t.display,
        labelT: route.labels.get(t.id) ?? 0.5,
        offset,
        shift,
        waypoints: doc.layout?.transitions[t.id]?.waypoints,
        curve: doc.layout?.transitions[t.id]?.curve,
        dim: options.highlightedTransitionIds ? !options.highlightedTransitionIds.has(t.id) : false,
        onSelect: options.onSelectTransition ? () => options.onSelectTransition!(t.id) : undefined,
        onContextMenu: options.onEdgeContextMenu
          ? (event) => options.onEdgeContextMenu!(t.id, event)
          : undefined,
        onLabelT: options.onLabelT ? (value) => options.onLabelT!(t.id, value) : undefined,
        onBend: options.onBend ? (param, value) => options.onBend!(t.id, param, value) : undefined,
        onWaypoints: options.onWaypoints ? (value) => options.onWaypoints!(t.id, value) : undefined,
      },
    });
  }
  // Старт «Создание задачи»: позиция из `layout.start` или на линии центра начального.
  // Для задач узел перетаскиваемый и выделяемый (панель веток старта, #1808 Р10).
  const allowStartBranches = (options.category ?? 'task') === 'task';
  if (initial && route.startBox) {
    const box = route.startBox;
    nodes.push({
      id: START_NODE_ID,
      type: 'start',
      position: { x: box.x, y: box.y },
      draggable: !readOnly && allowStartBranches,
      selectable: !readOnly && allowStartBranches,
      deletable: false,
      connectable: !readOnly,
      data: {
        readOnly,
        selected: options.selection?.kind === 'creation' || options.selection?.kind === 'start',
      },
    } satisfies StartFlowNode);
    edges.push({
      id: START_EDGE_ID,
      type: 'transition',
      source: START_NODE_ID,
      sourceHandle: 'r',
      target: initial.id,
      targetHandle: START_TARGET,
      selectable: false,
      deletable: false,
      reconnectable: readOnly ? false : 'target',
      markerEnd: ARROW_MARKER,
      data: {
        name: branches.length > 0 ? ui.automation.panel.startBranchDefault : '',
        display: 'button',
        labelT: 0.5,
        offset: U_BASE,
        shift: 0,
      },
    });
    for (const branch of branches) {
      const h = route.branchHandles.get(branch.id);
      if (!h) continue;
      const selected =
        options.selection?.kind === 'start_branch' && options.selection.id === branch.id;
      const { offset, shift } = route.branchSpread.get(branch.id) ?? { offset: U_BASE, shift: 0 };
      const savedLayout = doc.layout?.startBranches?.[branch.id];
      edges.push({
        id: startBranchEdgeId(branch.id),
        type: 'transition',
        source: START_NODE_ID,
        sourceHandle: 'r',
        target: branch.toStageId,
        targetHandle: h.targetHandle,
        selected,
        deletable: !readOnly,
        reconnectable: readOnly ? false : 'target',
        markerEnd: selected ? ARROW_MARKER_SELECTED : ARROW_MARKER,
        data: {
          name: branch.name,
          display: 'button',
          variant: 'start-branch',
          badge:
            branch.formMode === 'custom'
              ? ui.automation.panel.startBranchCustomFormBadge
              : undefined,
          labelT: route.branchLabels.get(branch.id) ?? 0.5,
          offset,
          shift,
          waypoints: savedLayout?.waypoints,
          curve: savedLayout?.curve,
          onSelect: options.onSelectStartBranch
            ? () => options.onSelectStartBranch!(branch.id)
            : undefined,
          onContextMenu: options.onStartBranchContextMenu
            ? (event) => options.onStartBranchContextMenu!(branch.id, event)
            : undefined,
          onLabelT: options.onStartBranchLabelT
            ? (value) => options.onStartBranchLabelT!(branch.id, value)
            : undefined,
          onWaypoints: options.onStartBranchWaypoints
            ? (value) => options.onStartBranchWaypoints!(branch.id, value)
            : undefined,
        },
      });
    }
  }

  // Выделенная стрелка — последней: поверх соседних линий, но ПОД слоем
  // подписей (z-index ребра не поднимаем — иначе линия перечёркивала чипы).
  edges.sort((a, b) => Number(a.selected) - Number(b.selected));

  return { nodes, edges };
}
