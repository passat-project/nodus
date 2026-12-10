import type { Connection, Edge, EdgeTypes, Node, NodeTypes, XYPosition } from '@xyflow/react';
import type {
  ProjectSchemeDocument,
  ProjectSchemeProblem,
  WorkflowDocument,
} from '@nodus/contracts';
import { PROJECT_SCHEME_LIMITS, ui } from '@nodus/contracts';
import { toast } from 'sonner';

import { deleteSchemeAreas, type CardReparentIntent } from './scheme-area-geometry.js';
import {
  applySchemeNodePosition,
  buildConnectedSchemeEdge,
  reconnectSchemeEdge,
  resolveSchemeEdgeSelection,
  resolveSchemeNodeSelection,
} from './scheme-connect-helpers.js';
import type { SchemeContextMenuState } from './scheme-context-menu.js';
import { SchemeEdge } from './scheme-edge.js';
import type { SchemeSelection } from './scheme-inspector-area.js';
import { SchemeFolderAreaNode, SchemeWorkCardNode } from './scheme-nodes.js';

export {
  applySchemeDragNodes,
  canAddSchemeEdge,
  createNextSchemeCard,
  toggleSchemeMilestoneAuto,
} from './scheme-editor-handlers.js';

const EXTRA_NODE_TYPES: NodeTypes = {
  scheme_area: SchemeFolderAreaNode,
  scheme_card: SchemeWorkCardNode,
};
const EXTRA_EDGE_TYPES: EdgeTypes = { scheme_edge: SchemeEdge };

/** Собирает интерактивный объект `overlay` для единого `RouteCanvas` (ADR-0065 п. 4). */
export function buildSchemeCanvasOverlay(params: {
  nodes: readonly Node[];
  edges: readonly Edge[];
  stagePorts?: ReadonlyMap<string, ReadonlySet<string>>;
  selectedStagePorts?: ReadonlyMap<string, ReadonlySet<string>>;
  draft: ProjectSchemeDocument;
  workflow: WorkflowDocument | null;
  milestoneSet: ReadonlySet<string>;
  stageIds: ReadonlySet<string>;
  editingAreaId?: string | null;
  expandedCardIds?: ReadonlySet<string>;
  stageCountByTypeId?: ReadonlyMap<string, number>;
  readOnly: boolean;
  canManageWorkflow: boolean;
  setDrag: (next: { id: string; position: XYPosition } | null) => void;
  consumeDropOutcome?: (
    id: string,
    pos: XYPosition,
  ) => { position: XYPosition; reparentIntent?: CardReparentIntent };
  setDraft: (updater: (prev: ProjectSchemeDocument) => ProjectSchemeDocument) => void;
  setSelected: (next: SchemeSelection) => void;
  setEditingAreaId?: (next: string | null) => void;
  setContextMenu?: (next: SchemeContextMenuState | null) => void;
  openTaskType: (typeId: string) => void;
}) {
  const {
    nodes,
    edges,
    stagePorts,
    selectedStagePorts,
    draft,
    workflow,
    milestoneSet,
    stageIds,
    editingAreaId = null,
    expandedCardIds,
    stageCountByTypeId,
    readOnly,
    canManageWorkflow,
    setDrag,
    consumeDropOutcome,
    setDraft,
    setSelected,
    setEditingAreaId,
    setContextMenu,
    openTaskType,
  } = params;
  return {
    extraNodeTypes: EXTRA_NODE_TYPES,
    extraEdgeTypes: EXTRA_EDGE_TYPES,
    nodes,
    edges,
    stagePorts,
    selectedStagePorts,
    decorateEdge: (edge: Edge): Edge =>
      milestoneSet.has(edge.id)
        ? {
            ...edge,
            data: {
              ...edge.data,
              label: `⚡ ${String((edge.data as { label?: string })?.label ?? '')}`,
            },
          }
        : edge,
    ownsNode: (id: string) => id.startsWith('area:') || id.startsWith('card:'),
    ownsEdge: (id: string) => id.startsWith('edge:'),
    onNodeDragStart: (node: Node) => {
      setContextMenu?.(null);
      const next = resolveSchemeNodeSelection(node.id);
      if (!next) return;
      if (editingAreaId && (next.kind !== 'area' || next.id !== editingAreaId)) {
        const belongsToEditing =
          next.kind === 'card' &&
          draft.cards.find((c) => c.id === next.id)?.areaId === editingAreaId;
        if (!belongsToEditing) setEditingAreaId?.(null);
      }
      setSelected(next);
    },
    onNodeDrag: (id: string, pos: XYPosition) => {
      if (!readOnly) setDrag({ id, position: pos });
    },
    onNodeDragStop: (id: string, pos: XYPosition) => {
      setDrag(null);
      if (readOnly) return;
      const drop = consumeDropOutcome ? consumeDropOutcome(id, pos) : { position: pos };
      const nextScheme = applySchemeNodePosition(
        draft,
        id,
        { x: Math.round(drop.position.x), y: Math.round(drop.position.y) },
        { expandedCardIds, stageCountByTypeId, reparentIntent: drop.reparentIntent },
      );
      if (!nextScheme) return;
      setDraft(() => nextScheme);
      if (id.startsWith('card:') && setEditingAreaId) {
        const cardId = id.slice(5);
        const beforeArea = draft.cards.find((c) => c.id === cardId)?.areaId ?? null;
        const afterArea = nextScheme.cards.find((c) => c.id === cardId)?.areaId ?? null;
        if (beforeArea !== afterArea) setEditingAreaId(afterArea);
      }
    },
    onNodeClick: (node: Node) => {
      setContextMenu?.(null);
      const next = resolveSchemeNodeSelection(node.id);
      if (!next) return false;
      // Клик мимо редактируемой группы выходит из режима правки карточек внутри неё.
      if (editingAreaId) {
        const belongsToEditing =
          (next.kind === 'area' && next.id === editingAreaId) ||
          (next.kind === 'card' &&
            draft.cards.find((c) => c.id === next.id)?.areaId === editingAreaId);
        if (!belongsToEditing) setEditingAreaId?.(null);
      }
      setSelected(next);
      return true;
    },
    onNodeDoubleClick: (node: Node) => {
      if (node.id.startsWith('area:') && !readOnly) {
        const areaId = node.id.slice(5);
        const area = draft.areas.find((a) => a.id === areaId);
        if (area && !area.collapsed) {
          setEditingAreaId?.(editingAreaId === areaId ? null : areaId);
        }
        return;
      }
      if (!node.id.startsWith('card:')) return;
      const card = draft.cards.find((c) => c.id === node.id.slice(5));
      if (!card) return;
      if (card.areaId && editingAreaId !== card.areaId && !readOnly && setEditingAreaId) {
        setEditingAreaId(card.areaId);
        return;
      }
      if (canManageWorkflow) openTaskType(card.typeId);
    },
    onNodeContextMenu: (event: React.MouseEvent, node: Node) => {
      const sel = resolveSchemeNodeSelection(node.id);
      if (!sel) return;
      setSelected(sel);
      setContextMenu?.({ kind: sel.kind, id: sel.id, x: event.clientX, y: event.clientY });
    },
    onEdgeClick: (edge: Edge) => {
      setContextMenu?.(null);
      setEditingAreaId?.(null);
      if (!edge.id.startsWith('edge:')) return false;
      const next = resolveSchemeEdgeSelection(edge.id, workflow);
      if (!next) return false;
      setSelected(next);
      return true;
    },
    isValidConnection: (c: Edge | Connection): boolean | null => {
      const srcCard = Boolean(c.source?.startsWith('card:'));
      const dstCard = Boolean(c.target?.startsWith('card:'));
      const srcArea = Boolean(c.source?.startsWith('area:'));
      const dstArea = Boolean(c.target?.startsWith('area:'));
      const touchesScheme = srcCard || dstCard || srcArea || dstArea;
      if (readOnly && touchesScheme) return false;
      const srcStage = Boolean(c.source && stageIds.has(c.source));
      const dstStage = Boolean(c.target && stageIds.has(c.target));
      if (srcCard && dstCard) return c.source !== c.target;
      // Разрешаем соединения между статусами и карточками, а также переподключение
      // концов существующих внешних связей свёрнутой области (`area:*`) на любой порт статуса.
      if ((srcStage && (dstCard || dstArea)) || ((srcCard || srcArea) && dstStage)) return true;
      if (touchesScheme) return false;
      return null;
    },
    onConnect: (conn: Connection) => {
      if (readOnly || draft.edges.length >= PROJECT_SCHEME_LIMITS.edges) return false;
      const res = buildConnectedSchemeEdge(
        conn.source,
        conn.target,
        workflow,
        conn.sourceHandle,
        conn.targetHandle,
      );
      if (!res) return false;
      if ('reason' in res) {
        toast.info(ui.projectScheme.scheme.milestoneNoIncomingTransition);
        return true;
      }
      setDraft((prev) => ({ ...prev, edges: [...prev.edges, res.edge] }));
      setSelected({ kind: 'edge', id: res.edge.id });
      return true;
    },
    onReconnect: (edge: Edge, conn: Connection) => {
      if (readOnly || !edge.id.startsWith('edge:')) return false;
      const edgeId = edge.id.slice(5);
      const res = reconnectSchemeEdge({
        scheme: draft,
        edgeId,
        source: conn.source,
        target: conn.target,
        sourceHandle: conn.sourceHandle,
        targetHandle: conn.targetHandle,
        workflow,
      });
      if (!res) return false;
      if ('reason' in res) {
        toast.info(ui.projectScheme.scheme.milestoneNoIncomingTransition);
        return true;
      }
      setDraft(() => res.scheme);
      setSelected({ kind: 'edge', id: edgeId });
      return true;
    },
    onDelete: (removedNodes: readonly Node[], removedEdges: readonly Edge[]) => {
      if (readOnly) return;
      const rmAreas = new Set(
        removedNodes.filter((n) => n.id.startsWith('area:')).map((n) => n.id.slice(5)),
      );
      const rmCards = new Set(
        removedNodes.filter((n) => n.id.startsWith('card:')).map((n) => n.id.slice(5)),
      );
      const rmEdges = new Set(
        removedEdges.filter((e) => e.id.startsWith('edge:')).map((e) => e.id.slice(5)),
      );
      if (rmAreas.size === 0 && rmCards.size === 0 && rmEdges.size === 0) return;
      setDraft((prev) => {
        const afterAreas = rmAreas.size > 0 ? deleteSchemeAreas(prev, rmAreas) : prev;
        return {
          ...afterAreas,
          cards: afterAreas.cards.filter((c) => !rmCards.has(c.id)),
          edges: afterAreas.edges.filter(
            (e) =>
              !rmEdges.has(e.id) &&
              !(e.source.kind === 'card' && rmCards.has(e.source.cardId)) &&
              !(e.target.kind === 'card' && rmCards.has(e.target.cardId)),
          ),
        };
      });
      if (editingAreaId && rmAreas.has(editingAreaId)) setEditingAreaId?.(null);
      setSelected(null);
    },
    onClearSelection: () => {
      setSelected(null);
      setEditingAreaId?.(null);
      setContextMenu?.(null);
    },
  };
}

/** Преобразует проблемы валидации схемы проекта в пункты единого `ProblemsChip` с переходом к элементу. */
export function mapSchemeProblemsToBarItems(
  problems: readonly ProjectSchemeProblem[],
  draft: ProjectSchemeDocument,
  clearRouteSelection: () => void,
  setSelected: (next: SchemeSelection) => void,
) {
  const labels = ui.projectScheme.scheme.problems;
  return problems.map((p, idx) => ({
    id: `scheme:${p.code}:${p.elementId ?? idx}`,
    severity: p.severity,
    message: labels[p.code] ?? p.code,
    onSelect: () => {
      if (!p.elementId) return;
      clearRouteSelection();
      if (draft.cards.some((c) => c.id === p.elementId)) {
        setSelected({ kind: 'card', id: p.elementId });
      } else if (draft.edges.some((e) => e.id === p.elementId)) {
        setSelected({ kind: 'edge', id: p.elementId });
      } else if (draft.areas.some((a) => a.id === p.elementId)) {
        setSelected({ kind: 'area', id: p.elementId });
      }
    },
  }));
}
