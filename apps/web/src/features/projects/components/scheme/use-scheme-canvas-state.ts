import { useCallback, useEffect, useState } from 'react';
import type { Connection, Edge, Node, OnNodeDrag, XYPosition } from '@xyflow/react';
import type { ProjectSchemeDocument, WorkflowDocument } from '@nodus/contracts';

import {
  applySchemeElementsDelete,
  resolveSchemeDoubleClick,
  runSchemeEditorConnect,
  runSchemeEditorReconnect,
  shouldExitAreaEditing,
} from './scheme-editor-handlers.js';
import type { CardReparentIntent } from './scheme-area-geometry.js';
import type { SchemeContextMenuState } from './scheme-context-menu.js';
import {
  applySchemeNodePosition,
  resolveSchemeEdgeSelection,
  resolveSchemeNodeSelection,
} from './scheme-graph-helpers.js';
import type { SchemeSelection } from './scheme-inspector-area.js';

/**
 * Общее UI-состояние интерактивного холста схемы проекта (единого и автономного):
 * выделение, режим правки группы по двойному клику (`Esc` закрывает), раскрытые статусы
 * карточек, контекстное меню ПКМ, drag-позиция и локальное сворачивание областей в `readOnly`.
 */
export function useSchemeCanvasUiState({
  readOnly,
  scheme,
  onUpdateScheme,
}: {
  readOnly: boolean;
  scheme: ProjectSchemeDocument;
  onUpdateScheme: (updater: (prev: ProjectSchemeDocument) => ProjectSchemeDocument) => void;
}) {
  const [selected, setSelected] = useState<SchemeSelection>(null);
  const [editingAreaId, setEditingAreaId] = useState<string | null>(null);
  const [expandedCardIds, setExpandedCardIds] = useState<ReadonlySet<string>>(() => new Set());
  const [contextMenu, setContextMenu] = useState<SchemeContextMenuState | null>(null);
  const [drag, setDrag] = useState<{ id: string; position: XYPosition } | null>(null);
  const [localCollapsed, setLocalCollapsed] = useState<Readonly<Record<string, boolean>>>({});

  // Esc выходит из режима правки карточек внутри области.
  useEffect(() => {
    if (!editingAreaId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setEditingAreaId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editingAreaId]);

  const resetUiState = useCallback(() => {
    setSelected(null);
    setEditingAreaId(null);
    setExpandedCardIds(new Set());
    setContextMenu(null);
    setDrag(null);
    setLocalCollapsed({});
  }, []);

  const toggleCollapseArea = useCallback(
    (areaId: string) => {
      if (editingAreaId === areaId) setEditingAreaId(null);
      if (readOnly) {
        const cur = localCollapsed[areaId] ?? scheme.areas.find((a) => a.id === areaId)?.collapsed;
        setLocalCollapsed((prev) => ({ ...prev, [areaId]: !cur }));
        return;
      }
      onUpdateScheme((prev) => ({
        ...prev,
        areas: prev.areas.map((a) => (a.id === areaId ? { ...a, collapsed: !a.collapsed } : a)),
      }));
    },
    [editingAreaId, readOnly, localCollapsed, scheme.areas, onUpdateScheme],
  );

  const toggleCardStages = useCallback((cardId: string) => {
    setExpandedCardIds((prev) => {
      const next = new Set(prev);
      if (next.has(cardId)) next.delete(cardId);
      else next.add(cardId);
      return next;
    });
  }, []);

  const toggleEditArea = useCallback((areaId: string) => {
    setEditingAreaId((prev) => (prev === areaId ? null : areaId));
  }, []);

  return {
    selected,
    setSelected,
    editingAreaId,
    setEditingAreaId,
    expandedCardIds,
    contextMenu,
    setContextMenu,
    drag,
    setDrag,
    localCollapsed,
    resetUiState,
    toggleCollapseArea,
    toggleCardStages,
    toggleEditArea,
  };
}

/** Собирает обработчики `FlowCanvas` для автономного редактора схемы идущего проекта. */
export function buildProjectSchemeFlowHandlers(params: {
  scheme: ProjectSchemeDocument;
  workflow: WorkflowDocument | null;
  readOnly: boolean;
  canManageWorkflow: boolean;
  protectedAreaIds: ReadonlySet<string>;
  firedCardIds: readonly string[];
  firedEdgeIds: readonly string[];
  stageCountByTypeId: ReadonlyMap<string, number>;
  uiState: ReturnType<typeof useSchemeCanvasUiState>;
  consumeDropOutcome?: (
    id: string,
    pos: XYPosition,
  ) => { position: XYPosition; reparentIntent?: CardReparentIntent };
  onChange: (next: ProjectSchemeDocument) => void;
  openTaskType: (typeId: string) => void;
}) {
  const {
    scheme,
    workflow,
    readOnly,
    canManageWorkflow,
    protectedAreaIds,
    firedCardIds,
    firedEdgeIds,
    stageCountByTypeId,
    uiState,
    consumeDropOutcome,
    onChange,
    openTaskType,
  } = params;
  const selectNodeAndSyncArea = (nodeId: string) => {
    uiState.setContextMenu(null);
    const next = resolveSchemeNodeSelection(nodeId);
    if (shouldExitAreaEditing(scheme, uiState.editingAreaId, next)) uiState.setEditingAreaId(null);
    uiState.setSelected(next);
  };
  const clearSelection = () => {
    uiState.setSelected(null);
    uiState.setEditingAreaId(null);
    uiState.setContextMenu(null);
  };
  const onNodeDragStart: OnNodeDrag<Node> = (_e, n) => selectNodeAndSyncArea(n.id);
  const onNodeDrag: OnNodeDrag<Node> = (_e, n) => {
    if (!readOnly) uiState.setDrag({ id: n.id, position: { x: n.position.x, y: n.position.y } });
  };
  const onNodeDragStop: OnNodeDrag<Node> = (_e, n) => {
    uiState.setDrag(null);
    if (readOnly) return;
    const cardId = n.id.startsWith('card:') ? n.id.slice(5) : null;
    const drop = consumeDropOutcome
      ? consumeDropOutcome(n.id, n.position)
      : { position: n.position };
    const next = applySchemeNodePosition(
      scheme,
      n.id,
      { x: Math.round(drop.position.x), y: Math.round(drop.position.y) },
      {
        expandedCardIds: uiState.expandedCardIds,
        stageCountByTypeId,
        lockedReparent: cardId !== null && firedCardIds.includes(cardId),
        reparentIntent: drop.reparentIntent,
      },
    );
    if (!next) return;
    onChange(next);
    if (cardId) {
      const beforeArea = scheme.cards.find((c) => c.id === cardId)?.areaId ?? null;
      const afterArea = next.cards.find((c) => c.id === cardId)?.areaId ?? null;
      if (beforeArea !== afterArea) uiState.setEditingAreaId(afterArea);
    }
  };
  return {
    clearSelection,
    onConnect: (conn: Connection) =>
      runSchemeEditorConnect({
        scheme,
        conn,
        workflow,
        readOnly,
        onChange,
        setSelected: uiState.setSelected,
      }),
    onReconnect: (edge: Edge, conn: Connection) =>
      runSchemeEditorReconnect({
        scheme,
        edge,
        conn,
        workflow,
        readOnly,
        onChange,
        setSelected: uiState.setSelected,
      }),
    onDelete: ({ nodes: rn, edges: re }: { nodes: Node[]; edges: Edge[] }) => {
      if (readOnly) return;
      const next = applySchemeElementsDelete({
        scheme,
        removedNodes: rn,
        removedEdges: re,
        protectedAreaIds,
        firedCardIds,
        firedEdgeIds,
      });
      if (!next) return;
      onChange(next);
      uiState.setSelected(null);
      uiState.setEditingAreaId(null);
    },
    onNodeDragStart,
    onNodeDrag,
    onNodeDragStop,
    onNodeClick: (_e: React.MouseEvent, n: Node) => selectNodeAndSyncArea(n.id),
    onNodeDoubleClick: (_e: React.MouseEvent, n: Node) => {
      const action = resolveSchemeDoubleClick({
        nodeId: n.id,
        scheme,
        editingAreaId: uiState.editingAreaId,
        readOnly,
        canManageWorkflow,
      });
      if (action?.kind === 'toggle_area') uiState.setEditingAreaId(action.areaId);
      else if (action?.kind === 'open_task_type') openTaskType(action.typeId);
    },
    onNodeContextMenu: (e: React.MouseEvent, n: Node) => {
      const sel = resolveSchemeNodeSelection(n.id);
      if (!sel) return;
      e.preventDefault();
      uiState.setSelected(sel);
      uiState.setContextMenu({ kind: sel.kind, id: sel.id, x: e.clientX, y: e.clientY });
    },
    onEdgeClick: (_e: React.MouseEvent, edge: Edge) => {
      uiState.setContextMenu(null);
      uiState.setEditingAreaId(null);
      const next = resolveSchemeEdgeSelection(edge.id, workflow);
      if (next) uiState.setSelected(next);
    },
    onPaneClick: clearSelection,
  };
}
