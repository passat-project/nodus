import type { Edge } from '@xyflow/react';
import type {
  ProjectSchemeCard,
  ProjectSchemeDocument,
  StageColor,
  WorkflowDocument,
} from '@nodus/contracts';

import type { SchemeTaskStageSummary } from '../../api/project-scheme.js';
import type { SchemeEdgeData } from './scheme-edge.js';
import { schemeEdgeLabel } from './scheme-graph-helpers.js';

/** Итог сборки рёбер слоя схемы проекта + индексы занятых/выделенных портов узлов. */
export interface BuiltSchemeEdgesResult {
  edges: Edge[];
  incomingNodes: ReadonlySet<string>;
  outgoingNodes: ReadonlySet<string>;
  usedStagesByCard: ReadonlyMap<string, ReadonlySet<string>>;
  selectedPortsByNode: ReadonlyMap<string, ReadonlySet<string>>;
}

/**
 * Собирает массив рёбер React Flow (`scheme_edge`) и вычисляет занятые и выделенные порты
 * карточек и свёрнутых областей (включая порты конкретных статусов `stage:<id>`).
 */
export function buildSchemeOverlayEdges(params: {
  scheme: ProjectSchemeDocument;
  workflow: WorkflowDocument | null;
  cardById: ReadonlyMap<string, ProjectSchemeCard>;
  collapsedAreas: ReadonlySet<string>;
  stageNodeIds: ReadonlySet<string>;
  transitionTargetStage: ReadonlyMap<string, string>;
  stageInfoByKey: ReadonlyMap<string, SchemeTaskStageSummary>;
  firedEdges: ReadonlySet<string>;
  problemElements: ReadonlySet<string | undefined>;
  selectedEdgeId: string | null;
}): BuiltSchemeEdgesResult {
  const {
    scheme,
    workflow,
    cardById,
    collapsedAreas,
    stageNodeIds,
    transitionTargetStage,
    stageInfoByKey,
    firedEdges,
    problemElements,
    selectedEdgeId,
  } = params;

  const edges: Edge[] = [];
  const incomingNodes = new Set<string>();
  const outgoingNodes = new Set<string>();
  const usedStagesByCard = new Map<string, Set<string>>();
  const selectedPortsByNode = new Map<string, Set<string>>();
  const markSelected = (nodeId: string, handleId: string) => {
    const set = selectedPortsByNode.get(nodeId) ?? new Set<string>();
    set.add(handleId);
    selectedPortsByNode.set(nodeId, set);
  };

  for (const edge of scheme.edges) {
    const src = edge.source;
    const tgt = edge.target;
    let sourceNodeId: string | null = null;
    let sourceHandle: string | undefined;
    let stageColor: StageColor | null = null;
    let stageLabel: string | null = null;

    if (src.kind === 'card') {
      const card = cardById.get(src.cardId);
      if (card) {
        const isCollapsed = Boolean(card.areaId && collapsedAreas.has(card.areaId));
        sourceNodeId = isCollapsed ? `area:${card.areaId}` : `card:${card.id}`;
        const isStageTrigger =
          (src.trigger === 'stage_reached' || src.trigger === 'stage_at_least') &&
          Boolean(src.stageId);
        if (!isCollapsed && isStageTrigger && src.stageId) {
          sourceHandle = `stage:${src.stageId}`;
          const set = usedStagesByCard.get(card.id) ?? new Set<string>();
          set.add(src.stageId);
          usedStagesByCard.set(card.id, set);
          const stInfo = stageInfoByKey.get(`${card.typeId}:${src.stageId}`);
          if (stInfo) {
            stageColor = stInfo.color;
            stageLabel = stInfo.name;
          }
        } else {
          sourceHandle = 'out';
          outgoingNodes.add(sourceNodeId);
        }
      }
    } else if (src.kind === 'project_stage' && stageNodeIds.has(src.stageId)) {
      sourceNodeId = src.stageId;
    } else if (src.kind === 'folder_action') {
      sourceNodeId = `area:${src.areaId}`;
      sourceHandle = 'out';
      outgoingNodes.add(sourceNodeId);
    } else if (src.kind === 'project_transition') {
      const st = workflow?.transitions.find((t) => t.id === src.transitionId)?.fromStageId;
      sourceNodeId = st && stageNodeIds.has(st) ? st : (workflow?.stages[0]?.id ?? null);
    } else if (src.kind === 'project_action') {
      const st = workflow?.actions?.find((a) => a.id === src.actionId)?.stageId;
      sourceNodeId = st && stageNodeIds.has(st) ? st : (workflow?.stages[0]?.id ?? null);
    }

    let targetNodeId: string | null = null;
    let targetHandle: string | undefined;
    if (tgt.kind === 'card') {
      const card = cardById.get(tgt.cardId);
      if (card) {
        targetNodeId =
          card.areaId && collapsedAreas.has(card.areaId)
            ? `area:${card.areaId}`
            : `card:${card.id}`;
        targetHandle = 'in';
        incomingNodes.add(targetNodeId);
      }
    } else if (tgt.kind === 'project_transition') {
      const toStage = transitionTargetStage.get(tgt.transitionId);
      if (toStage && stageNodeIds.has(toStage)) targetNodeId = toStage;
    }

    if (!sourceNodeId || !targetNodeId) continue;
    const isEdgeSelected = selectedEdgeId === edge.id;
    if (isEdgeSelected) {
      if (sourceHandle) markSelected(sourceNodeId, sourceHandle);
      if (targetHandle) markSelected(targetNodeId, targetHandle);
    }
    const data: SchemeEdgeData = {
      edgeId: edge.id,
      mode: edge.mode,
      label: stageLabel ?? schemeEdgeLabel(edge, workflow),
      stageColor,
      enabled: edge.enabled !== false,
      fired: firedEdges.has(edge.id),
      hasProblem: problemElements.has(edge.id),
    };
    edges.push({
      id: `edge:${edge.id}`,
      type: 'scheme_edge',
      source: sourceNodeId,
      target: targetNodeId,
      ...(sourceHandle ? { sourceHandle } : {}),
      ...(targetHandle ? { targetHandle } : {}),
      selected: isEdgeSelected,
      data,
    });
  }

  return { edges, incomingNodes, outgoingNodes, usedStagesByCard, selectedPortsByNode };
}
