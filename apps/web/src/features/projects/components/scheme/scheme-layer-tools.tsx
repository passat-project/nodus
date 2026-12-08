import { FolderTree, Link2, SquarePlus } from 'lucide-react';
import type { Connection, Edge, EdgeTypes, Node, NodeTypes, XYPosition } from '@xyflow/react';
import {
  PROJECT_SCHEME_LIMITS,
  ui,
  type ProjectSchemeDocument,
  type WorkflowDocument,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { toast } from 'sonner';

import { SchemeEdge } from './scheme-edge.js';
import {
  applySchemeNodePosition,
  buildConnectedSchemeEdge,
  resolveSchemeEdgeSelection,
  resolveSchemeNodeSelection,
} from './scheme-connect-helpers.js';
import type { SchemeSelection } from './scheme-inspector-area.js';
import { SchemeFolderAreaNode, SchemeWorkCardNode } from './scheme-nodes.js';

const EXTRA_NODE_TYPES: NodeTypes = {
  scheme_area: SchemeFolderAreaNode,
  scheme_card: SchemeWorkCardNode,
};
const EXTRA_EDGE_TYPES: EdgeTypes = { scheme_edge: SchemeEdge };
const TOOL_CLASS = 'gap-1 pr-1.5 @min-[1040px]:pr-2 @max-[1040px]:px-2';
const FULL_LABEL = 'hidden @min-[1040px]:inline';
const TOOL_ICON = 'size-3.5 shrink-0';

/** Инструменты схемы проекта (`+ Карточка`, `+ Связь`, `Области`) в едином баре рамы (ADR-0065 п. 4). */
export function SchemeLayerBarTools({
  canAddCard,
  canAddEdge,
  canSyncAreas,
  onAddCard,
  onAddEdge,
  onSyncAreas,
}: {
  canAddCard: boolean;
  canAddEdge: boolean;
  canSyncAreas: boolean;
  onAddCard: () => void;
  onAddEdge: () => void;
  onSyncAreas: () => void;
}) {
  const s = ui.projectScheme.scheme;
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        aria-label={s.addCard}
        title={s.addCard}
        disabled={!canAddCard}
        className={TOOL_CLASS}
        onClick={onAddCard}
      >
        <SquarePlus className={TOOL_ICON} />
        <span className={FULL_LABEL}>{s.addCard}</span>
      </Button>
      <Button
        type="button"
        variant="ghost"
        aria-label={s.addEdge}
        title={s.addEdge}
        disabled={!canAddEdge}
        className={TOOL_CLASS}
        onClick={onAddEdge}
      >
        <Link2 className={TOOL_ICON} />
        <span className={FULL_LABEL}>{s.addEdge}</span>
      </Button>
      <Button
        type="button"
        variant="ghost"
        aria-label={s.syncAreas}
        title={s.syncAreas}
        disabled={!canSyncAreas}
        className={TOOL_CLASS}
        onClick={onSyncAreas}
      >
        <FolderTree className={TOOL_ICON} />
        <span className={FULL_LABEL}>{s.syncAreas}</span>
      </Button>
    </>
  );
}

/** Собирает интерактивный объект `overlay` для единого `RouteCanvas` (ADR-0065 п. 4). */
export function buildSchemeCanvasOverlay(params: {
  nodes: readonly Node[];
  edges: readonly Edge[];
  draft: ProjectSchemeDocument;
  workflow: WorkflowDocument | null;
  milestoneSet: ReadonlySet<string>;
  stageIds: ReadonlySet<string>;
  readOnly: boolean;
  canManageWorkflow: boolean;
  setDrag: (next: { id: string; position: XYPosition } | null) => void;
  setDraft: (updater: (prev: ProjectSchemeDocument) => ProjectSchemeDocument) => void;
  setSelected: (next: SchemeSelection) => void;
  openTaskType: (typeId: string) => void;
}) {
  const {
    nodes,
    edges,
    draft,
    workflow,
    milestoneSet,
    stageIds,
    readOnly,
    canManageWorkflow,
    setDrag,
    setDraft,
    setSelected,
    openTaskType,
  } = params;
  return {
    extraNodeTypes: EXTRA_NODE_TYPES,
    extraEdgeTypes: EXTRA_EDGE_TYPES,
    nodes,
    edges,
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
    onNodeDrag: (id: string, pos: XYPosition) => {
      if (!readOnly) setDrag({ id, position: pos });
    },
    onNodeDragStop: (id: string, pos: XYPosition) => {
      setDrag(null);
      if (readOnly) return;
      setDraft(
        (prev) =>
          applySchemeNodePosition(prev, id, { x: Math.round(pos.x), y: Math.round(pos.y) }) ?? prev,
      );
    },
    onNodeClick: (node: Node) => {
      const next = resolveSchemeNodeSelection(node.id);
      if (!next) return false;
      setSelected(next);
      return true;
    },
    onNodeDoubleClick: (node: Node) => {
      if (!canManageWorkflow || !node.id.startsWith('card:')) return;
      const card = draft.cards.find((c) => c.id === node.id.slice(5));
      if (card) openTaskType(card.typeId);
    },
    onEdgeClick: (edge: Edge) => {
      if (!edge.id.startsWith('edge:')) return false;
      const next = resolveSchemeEdgeSelection(edge.id, workflow);
      if (!next) return false;
      setSelected(next);
      return true;
    },
    isValidConnection: (c: Edge | Connection): boolean | null => {
      const srcCard = Boolean(c.source?.startsWith('card:'));
      const dstCard = Boolean(c.target?.startsWith('card:'));
      const srcStage = Boolean(c.source && stageIds.has(c.source));
      const dstStage = Boolean(c.target && stageIds.has(c.target));
      if (srcCard && dstCard) return c.source !== c.target;
      if ((srcStage && dstCard) || (srcCard && dstStage)) return true;
      if (srcCard || dstCard || c.source?.startsWith('area:') || c.target?.startsWith('area:'))
        return false;
      return null;
    },
    onConnect: (conn: Connection) => {
      if (readOnly || draft.edges.length >= PROJECT_SCHEME_LIMITS.edges) return false;
      const res = buildConnectedSchemeEdge(conn.source, conn.target, workflow);
      if (!res) return false;
      if ('reason' in res) {
        toast.info(ui.projectScheme.scheme.milestoneNoIncomingTransition);
        return true;
      }
      setDraft((prev) => ({ ...prev, edges: [...prev.edges, res.edge] }));
      setSelected({ kind: 'edge', id: res.edge.id });
      return true;
    },
    onDelete: (removedNodes: readonly Node[], removedEdges: readonly Edge[]) => {
      if (readOnly) return;
      const rmCards = new Set(
        removedNodes.filter((n) => n.id.startsWith('card:')).map((n) => n.id.slice(5)),
      );
      const rmEdges = new Set(
        removedEdges.filter((e) => e.id.startsWith('edge:')).map((e) => e.id.slice(5)),
      );
      if (rmCards.size === 0 && rmEdges.size === 0) return;
      setDraft((prev) => ({
        ...prev,
        cards: prev.cards.filter((c) => !rmCards.has(c.id)),
        edges: prev.edges.filter(
          (e) =>
            !rmEdges.has(e.id) &&
            !(e.source.kind === 'card' && rmCards.has(e.source.cardId)) &&
            !(e.target.kind === 'card' && rmCards.has(e.target.cardId)),
        ),
      }));
      setSelected(null);
    },
    onClearSelection: () => setSelected(null),
  };
}
