import type { Edge } from '@xyflow/react';
import type {
  FlowPoint,
  ProjectSchemeCard,
  ProjectSchemeDocument,
  StageColor,
  WorkflowDocument,
} from '@nodus/contracts';

import { ARROW_MARKER, ARROW_MARKER_SELECTED } from '../../../../shared/flow/flow-markers.js';
import type { SchemeTaskStageSummary } from '../../api/project-scheme.js';
import type { SchemeEdgeData } from './scheme-edge.js';
import { schemeEdgeLabel } from './scheme-graph-helpers.js';

/** Итог сборки рёбер слоя схемы проекта + индексы занятых и выделенных портов узлов. */
export interface BuiltSchemeEdgesResult {
  edges: Edge[];
  incomingNodes: ReadonlySet<string>;
  outgoingNodes: ReadonlySet<string>;
  usedStagesByCard: ReadonlyMap<string, ReadonlySet<string>>;
  selectedPortsByNode: ReadonlyMap<string, ReadonlySet<string>>;
  /** Занятые порты (`t1..l3`) на узлах-статусах проекта от связей схемы. */
  stagePorts: ReadonlyMap<string, ReadonlySet<string>>;
  /** Подсвеченные порты на узлах-статусах проекта для выделенной связи схемы. */
  selectedStagePorts: ReadonlyMap<string, ReadonlySet<string>>;
}

/** Добавляет порт в индекс `Map<nodeId, Set<handleId>>`. */
function addPort(map: Map<string, Set<string>>, nodeId: string, handleId: string): void {
  const set = map.get(nodeId) ?? new Set<string>();
  set.add(handleId);
  map.set(nodeId, set);
}

/**
 * Собирает массив рёбер React Flow (`scheme_edge`) и вычисляет занятые и выделенные порты
 * карточек, свёрнутых областей и статусов проекта:
 * - внутренние связи внутри свёрнутой области (`sourceNodeId === targetNodeId`) полностью скрываются;
 * - на статусах проекта уважаются сохранённые `sourceHandle`/`targetHandle` (по умолчанию `b2`);
 * - каждое ребро поддерживает переподключение концов, перетаскивание излома и подписи, как `TransitionEdge`.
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
  readOnly: boolean;
  onSelectEdge?: (edgeId: string) => void;
  onEdgeLabelT?: (edgeId: string, t: number) => void;
  onEdgeBend?: (edgeId: string, param: 'shift' | 'offset', value: number | null) => void;
  onEdgeWaypoints?: (edgeId: string, waypoints: readonly FlowPoint[] | null) => void;
  onEdgeContextMenu?: (edgeId: string, event: React.MouseEvent) => void;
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
    readOnly,
    onSelectEdge,
    onEdgeLabelT,
    onEdgeBend,
    onEdgeWaypoints,
    onEdgeContextMenu,
  } = params;

  const edges: Edge[] = [];
  const incomingNodes = new Set<string>();
  const outgoingNodes = new Set<string>();
  const usedStagesByCard = new Map<string, Set<string>>();
  const selectedPortsByNode = new Map<string, Set<string>>();
  const stagePorts = new Map<string, Set<string>>();
  const selectedStagePorts = new Map<string, Set<string>>();

  for (const edge of scheme.edges) {
    const src = edge.source;
    const tgt = edge.target;
    let sourceNodeId: string | null = null;
    let sourceHandle: string | undefined;
    let sourceIsStage = false;
    let stageColor: StageColor | null = null;
    let stageLabel: string | null = null;
    let usedCardStage: { cardId: string; stageId: string } | null = null;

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
          usedCardStage = { cardId: card.id, stageId: src.stageId };
          const stInfo = stageInfoByKey.get(`${card.typeId}:${src.stageId}`);
          if (stInfo) {
            stageColor = stInfo.color;
            stageLabel = stInfo.name;
          }
        } else {
          sourceHandle = 'out';
        }
      }
    } else if (src.kind === 'project_stage' && stageNodeIds.has(src.stageId)) {
      sourceNodeId = src.stageId;
      sourceHandle = edge.sourceHandle ?? 'b2';
      sourceIsStage = true;
    } else if (src.kind === 'folder_action') {
      sourceNodeId = `area:${src.areaId}`;
      sourceHandle = 'out';
    } else if (src.kind === 'project_transition') {
      const st = workflow?.transitions.find((t) => t.id === src.transitionId)?.fromStageId;
      sourceNodeId = st && stageNodeIds.has(st) ? st : (workflow?.stages[0]?.id ?? null);
      if (sourceNodeId) {
        sourceHandle = edge.sourceHandle ?? 'b2';
        sourceIsStage = true;
      }
    } else if (src.kind === 'project_action') {
      const st = workflow?.actions?.find((a) => a.id === src.actionId)?.stageId;
      sourceNodeId = st && stageNodeIds.has(st) ? st : (workflow?.stages[0]?.id ?? null);
      if (sourceNodeId) {
        sourceHandle = edge.sourceHandle ?? 'b2';
        sourceIsStage = true;
      }
    }

    let targetNodeId: string | null = null;
    let targetHandle: string | undefined;
    let targetIsStage = false;
    if (tgt.kind === 'card') {
      const card = cardById.get(tgt.cardId);
      if (card) {
        targetNodeId =
          card.areaId && collapsedAreas.has(card.areaId)
            ? `area:${card.areaId}`
            : `card:${card.id}`;
        targetHandle = 'in';
      }
    } else if (tgt.kind === 'project_transition') {
      const toStage = transitionTargetStage.get(tgt.transitionId);
      if (toStage && stageNodeIds.has(toStage)) {
        targetNodeId = toStage;
        targetHandle = edge.targetHandle ?? 'b2';
        targetIsStage = true;
      }
    }

    // Внутренние связи между карточками одной свёрнутой области (`area:X -> area:X`) полностью скрываем:
    // они не должны рисовать «обрубки» и ложно подсвечивать внешние порты свёрнутой папки.
    if (!sourceNodeId || !targetNodeId || sourceNodeId === targetNodeId) continue;

    if (usedCardStage) addPort(usedStagesByCard, usedCardStage.cardId, usedCardStage.stageId);
    else if (sourceIsStage && sourceHandle) addPort(stagePorts, sourceNodeId, sourceHandle);
    else if (sourceHandle === 'out') outgoingNodes.add(sourceNodeId);

    if (targetIsStage && targetHandle) addPort(stagePorts, targetNodeId, targetHandle);
    else if (targetHandle === 'in') incomingNodes.add(targetNodeId);

    const isEdgeSelected = selectedEdgeId === edge.id;
    if (isEdgeSelected) {
      if (sourceHandle) {
        addPort(
          sourceIsStage ? selectedStagePorts : selectedPortsByNode,
          sourceNodeId,
          sourceHandle,
        );
      }
      if (targetHandle) {
        addPort(
          targetIsStage ? selectedStagePorts : selectedPortsByNode,
          targetNodeId,
          targetHandle,
        );
      }
    }

    const data: SchemeEdgeData = {
      edgeId: edge.id,
      mode: edge.mode,
      label: stageLabel ?? schemeEdgeLabel(edge, workflow),
      stageColor,
      enabled: edge.enabled !== false,
      fired: firedEdges.has(edge.id),
      hasProblem: problemElements.has(edge.id),
      labelT: edge.labelT ?? 0.5,
      offset: edge.offset ?? 24,
      shift: edge.shift ?? 0,
      waypoints: edge.waypoints,
      curve: edge.curve,
      onSelect: onSelectEdge ? () => onSelectEdge(edge.id) : undefined,
      onContextMenu:
        !readOnly && onEdgeContextMenu ? (event) => onEdgeContextMenu(edge.id, event) : undefined,
      onLabelT: !readOnly && onEdgeLabelT ? (t) => onEdgeLabelT(edge.id, t) : undefined,
      onBend: !readOnly && onEdgeBend ? (param, val) => onEdgeBend(edge.id, param, val) : undefined,
      onWaypoints:
        !readOnly && onEdgeWaypoints ? (pts) => onEdgeWaypoints(edge.id, pts) : undefined,
    };
    edges.push({
      id: `edge:${edge.id}`,
      type: 'scheme_edge',
      source: sourceNodeId,
      target: targetNodeId,
      ...(sourceHandle ? { sourceHandle } : {}),
      ...(targetHandle ? { targetHandle } : {}),
      selected: isEdgeSelected,
      reconnectable: !readOnly,
      markerEnd: isEdgeSelected ? ARROW_MARKER_SELECTED : ARROW_MARKER,
      zIndex: 5,
      data,
    });
  }

  // Выделенная стрелка рисуется последней поверх соседних линий, но всё ещё на слое 5 (под чипами слоя 10).
  edges.sort((a, b) => Number(Boolean(a.selected)) - Number(Boolean(b.selected)));

  return {
    edges,
    incomingNodes,
    outgoingNodes,
    usedStagesByCard,
    selectedPortsByNode,
    stagePorts,
    selectedStagePorts,
  };
}
