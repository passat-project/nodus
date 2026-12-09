import { useCallback, useEffect, useMemo } from 'react';
import {
  ReactFlowProvider,
  type Connection,
  type Edge,
  type EdgeTypes,
  type Node,
  type NodeTypes,
  type OnNodeDrag,
} from '@xyflow/react';
import { PROJECT_SCHEME_LIMITS, ui, type ProjectSchemeDocument } from '@nodus/contracts';
import { toast } from 'sonner';

import { useOpenCard } from '../../../../app/shell/use-card-stack.js';
import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import { FlowCanvas } from '../../../../shared/flow/flow-canvas.js';
import { useSchemeTaskTypeFacts } from '../../api/project-scheme.js';
import { SchemeEdge } from './scheme-edge.js';
import {
  applySchemeElementsDelete,
  resolveSchemeDoubleClick,
  shouldExitAreaEditing,
} from './scheme-editor-handlers.js';
import { SchemeEditorToolbar } from './scheme-editor-toolbar.js';
import { buildProjectSchemeFlowGraph, syncAreasFromFolderTree } from './scheme-graph-builder.js';
import { canAddSchemeEdge, createNextSchemeCard } from './scheme-layer-helpers.js';
import {
  applyLocalCollapsedAreas,
  applySchemeNodePosition,
  buildConnectedSchemeEdge,
  buildDefaultSchemeEdge,
  collectProtectedAreaIds,
  resolveSchemeEdgeSelection,
  resolveSchemeNodeSelection,
  validateSchemeDraft,
  type ProjectSchemeEditorProps,
} from './scheme-graph-helpers.js';
import { SchemeLayerInspector } from './scheme-layer-tools.js';
import { SchemeFolderAreaNode, SchemeWorkCardNode } from './scheme-nodes.js';
import { useSchemeCanvasUiState } from './use-scheme-canvas-state.js';

const EXTRA_NODE_TYPES: NodeTypes = {
  scheme_area: SchemeFolderAreaNode,
  scheme_card: SchemeWorkCardNode,
};
const EXTRA_EDGE_TYPES: EdgeTypes = { scheme_edge: SchemeEdge };

/** Интерактивный холст схемы идущего проекта (`ProjectSchemeDialog`, #38 п.15). */
export function ProjectSchemeEditor(props: ProjectSchemeEditorProps) {
  const {
    fitKey,
    projectTypeId,
    workflow,
    folderTree,
    scheme,
    nodeKinds,
    processTypes,
    roles,
    readOnly,
    canManageWorkflow = false,
    dirty,
    saving,
    passedStageIds = [],
    completedCardIds = [],
    firedCardIds = [],
    firedEdgeIds = [],
    onChange,
    onSave,
    onErrorCountChange,
    showSaveButton = true,
  } = props;
  const openCard = useOpenCard();
  const applyUpdater = useCallback(
    (updater: (prev: ProjectSchemeDocument) => ProjectSchemeDocument) => onChange(updater(scheme)),
    [onChange, scheme],
  );
  const uiState = useSchemeCanvasUiState({ readOnly, scheme, onUpdateScheme: applyUpdater });
  const fieldDefsQuery = useCustomFieldDefinitions();
  const fieldDefs = useMemo(() => fieldDefsQuery.data ?? [], [fieldDefsQuery.data]);
  const activeTaskTypes = useMemo(
    () => processTypes.filter((t) => t.category === 'task' && t.archivedAt === null),
    [processTypes],
  );
  const {
    facts: taskTypeFacts,
    stagesByTypeId,
    loading: taskTypesLoading,
  } = useSchemeTaskTypeFacts(processTypes, scheme, projectTypeId);
  const stageCountByTypeId = useMemo(
    () => new Map([...(stagesByTypeId?.entries() ?? [])].map(([k, v]) => [k, v.length] as const)),
    [stagesByTypeId],
  );
  const effectiveScheme = useMemo(
    () => applyLocalCollapsedAreas(scheme, readOnly, uiState.localCollapsed),
    [scheme, readOnly, uiState.localCollapsed],
  );
  const problems = validateSchemeDraft({
    scheme,
    workflow,
    folderTree,
    roles,
    nodeKinds,
    taskTypeFacts,
    fieldDefs,
    loading: taskTypesLoading || fieldDefsQuery.isPending,
  });
  const errorProblems = problems.filter((p) => p.severity === 'error');
  const warningProblems = problems.filter((p) => p.severity === 'warning');
  useEffect(() => {
    onErrorCountChange?.(errorProblems.length);
  }, [errorProblems.length, onErrorCountChange]);

  const graph = buildProjectSchemeFlowGraph({
    workflow,
    folderTree,
    scheme: effectiveScheme,
    nodeKinds,
    processTypes,
    roles,
    problems,
    selectedId: uiState.selected,
    readOnly,
    canManageWorkflow,
    currentStageId: props.currentStageId,
    passedStageIds,
    completedCardIds,
    firedCardIds,
    firedEdgeIds,
    editingAreaId: uiState.editingAreaId,
    expandedCardIds: uiState.expandedCardIds,
    stagesByTypeId,
    onToggleCollapseArea: uiState.toggleCollapseArea,
    onToggleCardStages: uiState.toggleCardStages,
  });

  const displayedNodes = uiState.drag
    ? graph.nodes.map((n) =>
        n.id === uiState.drag!.id ? { ...n, position: uiState.drag!.position } : n,
      )
    : graph.nodes;
  const protectedAreaIds = collectProtectedAreaIds(scheme, firedCardIds);

  const handleConnect = (conn: Connection) => {
    if (readOnly || scheme.edges.length >= PROJECT_SCHEME_LIMITS.edges) return;
    const res = buildConnectedSchemeEdge(conn.source, conn.target, workflow, conn.sourceHandle);
    if (!res) return;
    if ('reason' in res)
      return void toast.info(ui.projectScheme.scheme.milestoneNoIncomingTransition);
    onChange({ ...scheme, edges: [...scheme.edges, res.edge] });
    uiState.setSelected({ kind: 'edge', id: res.edge.id });
  };
  const handleNodeDrag: OnNodeDrag<Node> = (_e, n) => {
    if (!readOnly) uiState.setDrag({ id: n.id, position: { x: n.position.x, y: n.position.y } });
  };
  const handleNodeDragStop: OnNodeDrag<Node> = (_e, n) => {
    uiState.setDrag(null);
    if (readOnly) return;
    const pos = { x: Math.round(n.position.x), y: Math.round(n.position.y) };
    const next = applySchemeNodePosition(scheme, n.id, pos, {
      expandedCardIds: uiState.expandedCardIds,
      stageCountByTypeId,
    });
    if (next) onChange(next);
  };
  const handleDelete = ({ nodes: rn, edges: re }: { nodes: Node[]; edges: Edge[] }) => {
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
  };

  return (
    <ReactFlowProvider>
      <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
        <SchemeEditorToolbar
          leading={props.leading}
          readOnly={readOnly}
          canAddCard={
            activeTaskTypes.length > 0 && scheme.cards.length < PROJECT_SCHEME_LIMITS.cards
          }
          canAddEdge={canAddSchemeEdge(scheme, workflow)}
          canSyncAreas={Boolean(folderTree?.length)}
          errorProblems={errorProblems}
          warningProblems={warningProblems}
          showSaveButton={showSaveButton}
          dirty={dirty}
          saving={saving}
          onAddCard={() => {
            if (readOnly) return;
            const nextCard = createNextSchemeCard(scheme, activeTaskTypes, uiState.selected);
            if (!nextCard) return;
            onChange({ ...scheme, cards: [...scheme.cards, nextCard] });
            uiState.setSelected({ kind: 'card', id: nextCard.id });
          }}
          onAddEdge={() => {
            if (readOnly) return;
            const nextEdge = buildDefaultSchemeEdge(scheme, workflow);
            if (!nextEdge) return;
            onChange({ ...scheme, edges: [...scheme.edges, nextEdge] });
            uiState.setSelected({ kind: 'edge', id: nextEdge.id });
          }}
          onSyncAreas={() =>
            !readOnly && onChange(syncAreasFromFolderTree(scheme, folderTree, protectedAreaIds))
          }
          onSave={onSave}
        />
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <div className="relative min-w-0 flex-1">
            <FlowCanvas
              nodes={displayedNodes}
              edges={graph.edges}
              extraNodeTypes={EXTRA_NODE_TYPES}
              extraEdgeTypes={EXTRA_EDGE_TYPES}
              interactive={!readOnly}
              fitKey={fitKey}
              onConnect={handleConnect}
              onDelete={handleDelete}
              onNodeDrag={handleNodeDrag}
              onNodeDragStop={handleNodeDragStop}
              onNodeClick={(_e, n) => {
                uiState.setContextMenu(null);
                const next = resolveSchemeNodeSelection(n.id);
                if (shouldExitAreaEditing(scheme, uiState.editingAreaId, next)) {
                  uiState.setEditingAreaId(null);
                }
                uiState.setSelected(next);
              }}
              onNodeDoubleClick={(_e, n) => {
                const action = resolveSchemeDoubleClick({
                  nodeId: n.id,
                  scheme,
                  editingAreaId: uiState.editingAreaId,
                  readOnly,
                  canManageWorkflow,
                });
                if (action?.kind === 'toggle_area') uiState.setEditingAreaId(action.areaId);
                else if (action?.kind === 'open_task_type') {
                  openCard({ kind: 'process-type', id: action.typeId });
                }
              }}
              onNodeContextMenu={(e, n) => {
                const sel = resolveSchemeNodeSelection(n.id);
                if (!sel) return;
                e.preventDefault();
                uiState.setSelected(sel);
                uiState.setContextMenu({ kind: sel.kind, id: sel.id, x: e.clientX, y: e.clientY });
              }}
              onEdgeClick={(_e, edge) => {
                uiState.setContextMenu(null);
                uiState.setEditingAreaId(null);
                const next = resolveSchemeEdgeSelection(edge.id, workflow);
                if (next) uiState.setSelected(next);
              }}
              onPaneClick={() => {
                uiState.setSelected(null);
                uiState.setEditingAreaId(null);
                uiState.setContextMenu(null);
              }}
            />
          </div>
          <SchemeLayerInspector
            selected={uiState.selected}
            contextMenu={uiState.contextMenu}
            editingAreaId={uiState.editingAreaId}
            scheme={effectiveScheme}
            workflow={workflow}
            folderTree={folderTree}
            nodeKinds={nodeKinds}
            processTypes={processTypes}
            roles={roles}
            readOnly={readOnly}
            canManageWorkflow={canManageWorkflow}
            completedCardIds={completedCardIds}
            firedCardIds={firedCardIds}
            firedEdgeIds={firedEdgeIds}
            protectedAreaIds={protectedAreaIds}
            onChange={onChange}
            onToggleCollapseArea={uiState.toggleCollapseArea}
            onToggleEditArea={uiState.toggleEditArea}
            onOpenTaskType={(typeId) =>
              canManageWorkflow && openCard({ kind: 'process-type', id: typeId })
            }
            onClose={() => {
              uiState.setSelected(null);
              uiState.setEditingAreaId(null);
            }}
            onCloseMenu={() => uiState.setContextMenu(null)}
          />
        </div>
      </div>
    </ReactFlowProvider>
  );
}
