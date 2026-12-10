import type { Edge, Node } from '@xyflow/react';
import type {
  FlowPoint,
  FolderTreeNode,
  NodeKind,
  ProcessType,
  ProjectSchemeCard,
  ProjectSchemeDocument,
  ProjectSchemeProblem,
  ProjectTypeRole,
  WorkflowDocument,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { buildRouteGraph } from '../../../../shared/flow/route-graph.js';
import type { SchemeTaskStageSummary } from '../../api/project-scheme.js';
import { computeAreaEnvelope } from './scheme-area-geometry.js';
import { buildSchemeOverlayEdges } from './scheme-graph-edges.js';
import { schemeAssigneeLabel, schemeDeadlineLabel } from './scheme-graph-helpers.js';
import type { SchemeFolderAreaData, SchemeWorkCardData } from './scheme-nodes.js';

export {
  createSchemeElementId,
  defaultCardForType,
  schemeAssigneeLabel,
  schemeDeadlineLabel,
  schemeEdgeLabel,
  syncAreasFromFolderTree,
} from './scheme-graph-helpers.js';

/** Параметры построения слоя областей, карточек работ и связей схемы проекта. */
export interface ProjectSchemeGraphParams {
  workflow: WorkflowDocument | null;
  folderTree: readonly FolderTreeNode[] | null | undefined;
  scheme: ProjectSchemeDocument;
  nodeKinds: readonly NodeKind[];
  processTypes: readonly ProcessType[];
  roles: readonly ProjectTypeRole[];
  problems: readonly ProjectSchemeProblem[];
  selectedId: { kind: 'area' | 'card' | 'edge' | 'transition'; id: string } | null;
  readOnly: boolean;
  canManageWorkflow?: boolean;
  currentStageId?: string | null;
  passedStageIds?: readonly string[];
  completedCardIds?: readonly string[];
  firedCardIds?: readonly string[];
  firedEdgeIds?: readonly string[];
  editingAreaId?: string | null;
  dropTargetAreaId?: string | null;
  detachHoldingAreaId?: string | null;
  detachReadyAreaId?: string | null;
  expandedCardIds?: ReadonlySet<string>;
  stagesByTypeId?: ReadonlyMap<string, readonly SchemeTaskStageSummary[]>;
  onToggleCollapseArea?: (areaId: string) => void;
  onToggleCardStages?: (cardId: string) => void;
  onSelectEdge?: (edgeId: string) => void;
  onEdgeLabelT?: (edgeId: string, t: number) => void;
  onEdgeBend?: (edgeId: string, param: 'shift' | 'offset', value: number | null) => void;
  onEdgeWaypoints?: (edgeId: string, waypoints: readonly FlowPoint[] | null) => void;
}

/**
 * Строит ТОЛЬКО слой схемы проекта (области папок, карточки работ и связи `scheme_edge`)
 * для наложения на живой граф статусов `RouteCanvas` в едином холсте (ADR-0065 п. 4).
 */
export function buildProjectSchemeOverlayGraph(params: ProjectSchemeGraphParams): {
  nodes: Node[];
  edges: Edge[];
  stagePorts: ReadonlyMap<string, ReadonlySet<string>>;
  selectedStagePorts: ReadonlyMap<string, ReadonlySet<string>>;
} {
  const nodes: Node[] = [];
  const completedSet = new Set(params.completedCardIds ?? []);
  const firedCards = new Set(params.firedCardIds ?? []);
  const firedEdges = new Set(params.firedEdgeIds ?? []);
  const problemElements = new Set(params.problems.map((p) => p.elementId).filter(Boolean));
  const stageNodeIds = new Set(params.workflow?.stages.map((s) => s.id) ?? []);
  const transitionTargetStage = new Map(
    (params.workflow?.transitions ?? []).map((tr) => [tr.id, tr.toStageId] as const),
  );

  const treeById = new Map((params.folderTree ?? []).map((n) => [n.id, n] as const));
  const kindById = new Map(params.nodeKinds.map((k) => [k.id, k] as const));
  const typeById = new Map(params.processTypes.map((t) => [t.id, t] as const));
  const cardById = new Map(params.scheme.cards.map((c) => [c.id, c] as const));
  const stageCountByTypeId = new Map<string, number>();
  const stageInfoByKey = new Map<string, SchemeTaskStageSummary>();
  if (params.stagesByTypeId) {
    for (const [typeId, stages] of params.stagesByTypeId.entries()) {
      stageCountByTypeId.set(typeId, stages.length);
      for (const st of stages) stageInfoByKey.set(`${typeId}:${st.id}`, st);
    }
  }

  const cardsByArea = new Map<string, ProjectSchemeCard[]>();
  for (const card of params.scheme.cards) {
    if (!card.areaId) continue;
    const list = cardsByArea.get(card.areaId) ?? [];
    list.push(card);
    cardsByArea.set(card.areaId, list);
  }
  const collapsedAreas = new Set(params.scheme.areas.filter((a) => a.collapsed).map((a) => a.id));

  const builtEdges = buildSchemeOverlayEdges({
    scheme: params.scheme,
    workflow: params.workflow,
    cardById,
    collapsedAreas,
    stageNodeIds,
    transitionTargetStage,
    stageInfoByKey,
    firedEdges,
    problemElements,
    selectedEdgeId: params.selectedId?.kind === 'edge' ? params.selectedId.id : null,
    readOnly: params.readOnly,
    onSelectEdge: params.onSelectEdge,
    onEdgeLabelT: params.onEdgeLabelT,
    onEdgeBend: params.onEdgeBend,
    onEdgeWaypoints: params.onEdgeWaypoints,
  });

  for (const area of params.scheme.areas) {
    const treeNode = treeById.get(area.treeNodeId);
    const kind = treeNode ? kindById.get(treeNode.kindId) : undefined;
    const areaCards = cardsByArea.get(area.id) ?? [];
    const envelope = computeAreaEnvelope({
      area,
      cards: areaCards,
      expandedCardIds: params.expandedCardIds,
      stageCountByTypeId,
    });
    const isEditing = !params.readOnly && !area.collapsed && params.editingAreaId === area.id;
    const areaNodeId = `area:${area.id}`;
    const data: SchemeFolderAreaData = {
      areaId: area.id,
      name: treeNode?.name ?? area.treeNodeId,
      kindName: kind?.name ?? ui.projectScheme.scheme.areaLabel,
      icon: kind?.icon ?? 'folder',
      color: kind?.color ?? 'blue',
      collapsed: area.collapsed,
      editing: isEditing,
      dropTarget: params.dropTargetAreaId === area.id,
      detachState:
        params.detachHoldingAreaId === area.id
          ? 'holding'
          : params.detachReadyAreaId === area.id
            ? 'ready'
            : undefined,
      cardCount: areaCards.length,
      hasCondition: area.condition !== null,
      hasProblem: problemElements.has(area.id),
      hasIncoming: builtEdges.incomingNodes.has(areaNodeId),
      hasOutgoing: builtEdges.outgoingNodes.has(areaNodeId),
      selectedPorts: [...(builtEdges.selectedPortsByNode.get(areaNodeId) ?? [])],
      readOnly: params.readOnly,
      width: envelope.width,
      height: envelope.height,
      onToggleCollapse: params.onToggleCollapseArea,
    };
    nodes.push({
      id: areaNodeId,
      type: 'scheme_area',
      position: area.position,
      draggable: !params.readOnly && !isEditing,
      selected: params.selectedId?.kind === 'area' && params.selectedId.id === area.id,
      zIndex: area.collapsed ? 20 : 1,
      data,
    });
  }

  const incomingCardIds = new Set(
    params.scheme.edges
      .filter((e) => e.enabled !== false && e.target.kind === 'card')
      .map((e) => (e.target as { kind: 'card'; cardId: string }).cardId),
  );
  const existingAreaIds = new Set(params.scheme.areas.map((a) => a.id));

  for (const card of params.scheme.cards) {
    if (card.areaId && collapsedAreas.has(card.areaId)) continue;
    const taskType = typeById.get(card.typeId);
    const hasParentArea = card.areaId !== null && existingAreaIds.has(card.areaId);
    const lockedInArea = !params.readOnly && hasParentArea && params.editingAreaId !== card.areaId;
    const cardNodeId = `card:${card.id}`;
    const stages = params.stagesByTypeId?.get(card.typeId) ?? [];
    const stagesExpanded = !lockedInArea && (params.expandedCardIds?.has(card.id) ?? false);
    const isCardSelected =
      !lockedInArea && params.selectedId?.kind === 'card' && params.selectedId.id === card.id;
    const data: SchemeWorkCardData = {
      cardId: card.id,
      name: card.name,
      taskTypeName: taskType?.name ?? ui.projectScheme.scheme.cardTypeLabel,
      assigneeLabel: schemeAssigneeLabel(card, params.roles),
      deadlineLabel: schemeDeadlineLabel(card),
      createdBy: card.createdBy,
      isPerPick: card.quantity.kind === 'per_pick',
      isStartCard: card.createdBy === 'scheme' && !incomingCardIds.has(card.id),
      enabled: card.enabled !== false,
      completed: completedSet.has(card.id),
      fired: firedCards.has(card.id),
      hasCondition: card.condition !== null,
      hasProblem: problemElements.has(card.id),
      readOnly: params.readOnly,
      canManageWorkflow: params.canManageWorkflow,
      stages,
      stagesExpanded,
      usedStageIds: [...(builtEdges.usedStagesByCard.get(card.id) ?? [])],
      hasIncoming: builtEdges.incomingNodes.has(cardNodeId),
      hasOutgoing: builtEdges.outgoingNodes.has(cardNodeId),
      selectedPorts: [...(builtEdges.selectedPortsByNode.get(cardNodeId) ?? [])],
      lockedInArea,
      onToggleStages: params.onToggleCardStages,
    };
    nodes.push({
      id: cardNodeId,
      type: 'scheme_card',
      position: card.position,
      ...(hasParentArea ? { parentId: `area:${card.areaId}` } : {}),
      draggable: !params.readOnly && !lockedInArea,
      selectable: !lockedInArea,
      connectable: !params.readOnly && !lockedInArea,
      focusable: !lockedInArea,
      selected: isCardSelected,
      zIndex: stagesExpanded ? 60 : isCardSelected ? 25 : 20,
      ...(lockedInArea ? { style: { pointerEvents: 'none' } } : {}),
      data,
    });
  }

  return {
    nodes,
    edges: builtEdges.edges,
    stagePorts: builtEdges.stagePorts,
    selectedStagePorts: builtEdges.selectedStagePorts,
  };
}

/**
 * Собирает полный граф React Flow (`Node[]` + `Edge[]`) для автономного редактора схемы
 * идущего проекта (`ProjectSchemeDialog`, #38 п.15): статусы + слой областей/карточек/связей.
 */
export function buildProjectSchemeFlowGraph(params: ProjectSchemeGraphParams): {
  nodes: Node[];
  edges: Edge[];
} {
  const nodes: Node[] = [];
  const edges: Edge[] = [];
  const passedSet = new Set(params.passedStageIds ?? []);
  const milestoneSet = new Set(
    params.scheme.milestones.filter((m) => m.autoApply).map((m) => m.transitionId),
  );

  if (params.workflow && params.workflow.stages.length > 0) {
    const routeGraph = buildRouteGraph(params.workflow, {
      readOnly: true,
      currentStageId: params.currentStageId ?? undefined,
      selection:
        params.selectedId?.kind === 'transition'
          ? { kind: 'transition', id: params.selectedId.id }
          : null,
    });
    for (const n of routeGraph.nodes) {
      if (n.type === 'start') continue;
      nodes.push({
        ...n,
        draggable: false,
        data: {
          ...n.data,
          ...(n.type === 'status' && passedSet.has(n.id) ? { passed: true } : {}),
        },
      });
    }
    for (const e of routeGraph.edges) {
      const isMilestone = milestoneSet.has(e.id);
      edges.push({
        ...e,
        data: {
          ...e.data,
          ...(isMilestone
            ? { label: `⚡ ${String((e.data as { label?: string })?.label ?? '')}` }
            : {}),
        },
      });
    }
  }

  const overlay = buildProjectSchemeOverlayGraph(params);
  const statusNodes = nodes.map((n) => {
    if (n.type !== 'status') return n;
    const extraPorts = overlay.stagePorts.get(n.id);
    const extraSelected = overlay.selectedStagePorts.get(n.id);
    if (!extraPorts?.size && !extraSelected?.size) return n;
    const curPorts = (n.data.ports as string[] | undefined) ?? [];
    const curSelected = (n.data.selectedPorts as string[] | undefined) ?? [];
    return {
      ...n,
      data: {
        ...n.data,
        ports: extraPorts?.size ? [...new Set([...curPorts, ...extraPorts])] : curPorts,
        selectedPorts: extraSelected?.size
          ? [...new Set([...curSelected, ...extraSelected])]
          : curSelected,
      },
    };
  });
  return { nodes: [...statusNodes, ...overlay.nodes], edges: [...edges, ...overlay.edges] };
}
