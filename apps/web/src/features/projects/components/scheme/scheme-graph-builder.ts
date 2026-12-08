import type { Edge, Node } from '@xyflow/react';
import type {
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
import type { SchemeEdgeData } from './scheme-edge.js';
import {
  schemeAssigneeLabel,
  schemeDeadlineLabel,
  schemeEdgeLabel,
} from './scheme-graph-helpers.js';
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
  onToggleCollapseArea?: (areaId: string) => void;
}

/**
 * Строит ТОЛЬКО слой схемы проекта (области папок, карточки работ и связи `scheme_edge`)
 * для наложения на живой граф статусов `RouteCanvas` в едином холсте (ADR-0065 п. 4).
 */
export function buildProjectSchemeOverlayGraph(params: ProjectSchemeGraphParams): {
  nodes: Node[];
  edges: Edge[];
} {
  const nodes: Node[] = [];
  const edges: Edge[] = [];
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
  const cardsByArea = new Map<string, ProjectSchemeCard[]>();
  for (const card of params.scheme.cards) {
    if (!card.areaId) continue;
    const list = cardsByArea.get(card.areaId) ?? [];
    list.push(card);
    cardsByArea.set(card.areaId, list);
  }
  const collapsedAreas = new Set<string>();

  for (const area of params.scheme.areas) {
    const treeNode = treeById.get(area.treeNodeId);
    const kind = treeNode ? kindById.get(treeNode.kindId) : undefined;
    const areaCards = cardsByArea.get(area.id) ?? [];
    if (area.collapsed) collapsedAreas.add(area.id);
    const minHeight = Math.max(156, 68 + areaCards.length * 108);
    const data: SchemeFolderAreaData = {
      areaId: area.id,
      name: treeNode?.name ?? area.treeNodeId,
      kindName: kind?.name ?? ui.projectScheme.scheme.areaLabel,
      icon: kind?.icon ?? 'folder',
      color: kind?.color ?? 'blue',
      collapsed: area.collapsed,
      cardCount: areaCards.length,
      hasCondition: area.condition !== null,
      hasProblem: problemElements.has(area.id),
      width: area.width ?? 276,
      height: Math.max(area.height ?? 180, minHeight),
      onToggleCollapse: params.onToggleCollapseArea,
    };
    nodes.push({
      id: `area:${area.id}`,
      type: 'scheme_area',
      position: area.position,
      draggable: !params.readOnly,
      selected: params.selectedId?.kind === 'area' && params.selectedId.id === area.id,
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
    };
    nodes.push({
      id: `card:${card.id}`,
      type: 'scheme_card',
      position: card.position,
      ...(hasParentArea ? { parentId: `area:${card.areaId}`, extent: 'parent' as const } : {}),
      draggable: !params.readOnly,
      selected: params.selectedId?.kind === 'card' && params.selectedId.id === card.id,
      data,
    });
  }

  for (const edge of params.scheme.edges) {
    const src = edge.source;
    const tgt = edge.target;
    let sourceNodeId: string | null = null;
    if (src.kind === 'card') {
      const card = params.scheme.cards.find((c) => c.id === src.cardId);
      if (card) {
        sourceNodeId =
          card.areaId && collapsedAreas.has(card.areaId)
            ? `area:${card.areaId}`
            : `card:${card.id}`;
      }
    } else if (src.kind === 'project_stage' && stageNodeIds.has(src.stageId)) {
      sourceNodeId = src.stageId;
    } else if (src.kind === 'folder_action') {
      sourceNodeId = `area:${src.areaId}`;
    } else if (src.kind === 'project_transition') {
      const st = params.workflow?.transitions.find((t) => t.id === src.transitionId)?.fromStageId;
      sourceNodeId = st && stageNodeIds.has(st) ? st : (params.workflow?.stages[0]?.id ?? null);
    } else if (src.kind === 'project_action') {
      const st = params.workflow?.actions?.find((a) => a.id === src.actionId)?.stageId;
      sourceNodeId = st && stageNodeIds.has(st) ? st : (params.workflow?.stages[0]?.id ?? null);
    }

    let targetNodeId: string | null = null;
    if (tgt.kind === 'card') {
      const card = params.scheme.cards.find((c) => c.id === tgt.cardId);
      if (card) {
        targetNodeId =
          card.areaId && collapsedAreas.has(card.areaId)
            ? `area:${card.areaId}`
            : `card:${card.id}`;
      }
    } else if (tgt.kind === 'project_transition') {
      const toStage = transitionTargetStage.get(tgt.transitionId);
      if (toStage && stageNodeIds.has(toStage)) targetNodeId = toStage;
    }

    if (!sourceNodeId || !targetNodeId) continue;
    const data: SchemeEdgeData = {
      edgeId: edge.id,
      mode: edge.mode,
      label: schemeEdgeLabel(edge, params.workflow),
      enabled: edge.enabled !== false,
      fired: firedEdges.has(edge.id),
      hasProblem: problemElements.has(edge.id),
    };
    edges.push({
      id: `edge:${edge.id}`,
      type: 'scheme_edge',
      source: sourceNodeId,
      target: targetNodeId,
      selected: params.selectedId?.kind === 'edge' && params.selectedId.id === edge.id,
      data,
    });
  }

  return { nodes, edges };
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
  return { nodes: [...nodes, ...overlay.nodes], edges: [...edges, ...overlay.edges] };
}
