import { useCallback, useEffect, useMemo } from 'react';
import { ReactFlowProvider, type EdgeTypes, type NodeTypes } from '@xyflow/react';
import { PROJECT_SCHEME_LIMITS, type ProjectSchemeDocument } from '@nodus/contracts';

import { useOpenCard } from '../../../../app/shell/use-card-stack.js';
import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import { FlowCanvas } from '../../../../shared/flow/flow-canvas.js';
import { useSchemeTaskTypeFacts } from '../../api/project-scheme.js';
import { useSchemeCardDragDwell } from './use-scheme-card-drag-dwell.js';
import { SchemeEdge } from './scheme-edge.js';
import { canAddSchemeEdge, runSchemeToolbarAdd } from './scheme-editor-handlers.js';
import { SchemeEditorToolbar } from './scheme-editor-toolbar.js';
import { buildProjectSchemeFlowGraph, syncAreasFromFolderTree } from './scheme-graph-builder.js';
import {
  applyLocalCollapsedAreas,
  buildDefaultSchemeEdge,
  collectProtectedAreaIds,
  patchSchemeEdgeLayout,
  validateSchemeDraft,
  type ProjectSchemeEditorProps,
} from './scheme-graph-helpers.js';
import { SchemeLayerInspector } from './scheme-layer-tools.js';
import { SchemeFolderAreaNode, SchemeWorkCardNode } from './scheme-nodes.js';
import {
  buildProjectSchemeFlowHandlers,
  useSchemeCanvasUiState,
} from './use-scheme-canvas-state.js';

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

  const firedCardSet = useMemo(() => new Set(firedCardIds), [firedCardIds]);
  const dragDwell = useSchemeCardDragDwell({
    scheme: effectiveScheme,
    drag: uiState.drag,
    firedCardIds: firedCardSet,
    expandedCardIds: uiState.expandedCardIds,
    stageCountByTypeId,
  });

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
    dropTargetAreaId: dragDwell.dropTargetAreaId,
    detachHoldingAreaId: dragDwell.detachHoldingAreaId,
    detachReadyAreaId: dragDwell.detachReadyAreaId,
    expandedCardIds: uiState.expandedCardIds,
    stagesByTypeId,
    onToggleCollapseArea: uiState.toggleCollapseArea,
    onToggleCardStages: uiState.toggleCardStages,
    onSelectEdge: (edgeId) => {
      uiState.setContextMenu(null);
      uiState.setEditingAreaId(null);
      uiState.setSelected({ kind: 'edge', id: edgeId });
    },
    onEdgeLabelT: !readOnly
      ? (edgeId, labelT) => onChange(patchSchemeEdgeLayout(scheme, edgeId, { labelT }))
      : undefined,
    onEdgeBend: !readOnly
      ? (edgeId, param, value) =>
          onChange(patchSchemeEdgeLayout(scheme, edgeId, { [param]: value }))
      : undefined,
    onEdgeWaypoints: !readOnly
      ? (edgeId, waypoints) => onChange(patchSchemeEdgeLayout(scheme, edgeId, { waypoints }))
      : undefined,
  });
  const displayedNodes = dragDwell.effectiveDrag
    ? graph.nodes.map((n) =>
        n.id === dragDwell.effectiveDrag!.id
          ? { ...n, position: dragDwell.effectiveDrag!.position }
          : n,
      )
    : graph.nodes;
  const protectedAreaIds = collectProtectedAreaIds(scheme, firedCardIds);
  const flowHandlers = buildProjectSchemeFlowHandlers({
    scheme,
    workflow,
    readOnly,
    canManageWorkflow,
    protectedAreaIds,
    firedCardIds,
    firedEdgeIds,
    stageCountByTypeId,
    uiState,
    consumeDropOutcome: dragDwell.consumeDropOutcome,
    onChange,
    openTaskType: (typeId) => openCard({ kind: 'process-type', id: typeId }),
  });
  const addFromToolbar = (kind: 'card' | 'edge') =>
    runSchemeToolbarAdd({
      kind,
      scheme,
      workflow,
      activeTaskTypes,
      selected: uiState.selected,
      editingAreaId: uiState.editingAreaId,
      readOnly,
      buildDefaultEdge: buildDefaultSchemeEdge,
      onChange,
      setSelected: uiState.setSelected,
      setEditingAreaId: uiState.setEditingAreaId,
    });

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
          onAddCard={() => addFromToolbar('card')}
          onAddEdge={() => addFromToolbar('edge')}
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
              onConnect={flowHandlers.onConnect}
              onReconnect={flowHandlers.onReconnect}
              onDelete={flowHandlers.onDelete}
              onNodeDragStart={flowHandlers.onNodeDragStart}
              onNodeDrag={flowHandlers.onNodeDrag}
              onNodeDragStop={flowHandlers.onNodeDragStop}
              onNodeClick={flowHandlers.onNodeClick}
              onNodeDoubleClick={flowHandlers.onNodeDoubleClick}
              onNodeContextMenu={flowHandlers.onNodeContextMenu}
              onEdgeClick={flowHandlers.onEdgeClick}
              onPaneClick={flowHandlers.onPaneClick}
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
            onClose={flowHandlers.clearSelection}
            onCloseMenu={() => uiState.setContextMenu(null)}
          />
        </div>
      </div>
    </ReactFlowProvider>
  );
}
