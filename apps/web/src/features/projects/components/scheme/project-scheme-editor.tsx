import { useCallback, useEffect, useMemo, useState } from 'react';
import { ReactFlowProvider, type EdgeTypes, type NodeTypes } from '@xyflow/react';
import { PROJECT_SCHEME_LIMITS, type ProjectSchemeDocument } from '@nodus/contracts';

import { useOpenCard } from '../../../../app/shell/use-card-stack.js';
import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import {
  EdgeCurveContextMenu,
  type EdgeCurveMenuState,
} from '../../../../shared/flow/edge-curve-menu.js';
import { FlowCanvas } from '../../../../shared/flow/flow-canvas.js';
import { useSchemeTaskTypeFacts } from '../../api/project-scheme.js';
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
  const [edgeMenu, setEdgeMenu] = useState<EdgeCurveMenuState | null>(null);
  const openEdgeMenu = useCallback(
    (rawId: string, event: React.MouseEvent) => {
      if (readOnly) return;
      const id = rawId.startsWith('edge:') ? rawId.slice(5) : rawId;
      const found = scheme.edges.find((e) => e.id === id);
      if (!found) return;
      uiState.setContextMenu(null);
      uiState.setEditingAreaId(null);
      uiState.setSelected({ kind: 'edge', id });
      setEdgeMenu({
        edgeId: id,
        curve: found.curve === 'bezier' ? 'bezier' : 'orthogonal',
        x: event.clientX,
        y: event.clientY,
      });
    },
    [readOnly, scheme.edges, uiState],
  );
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
    onEdgeContextMenu: !readOnly ? openEdgeMenu : undefined,
  });
  const displayedNodes = uiState.drag
    ? graph.nodes.map((n) =>
        n.id === uiState.drag!.id ? { ...n, position: uiState.drag!.position } : n,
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
              onEdgeClick={(e, edge) => {
                setEdgeMenu(null);
                flowHandlers.onEdgeClick(e, edge);
              }}
              onEdgeContextMenu={
                !readOnly
                  ? (event, edge) => {
                      if (!edge.id.startsWith('edge:')) return;
                      event.preventDefault();
                      openEdgeMenu(edge.id, event);
                    }
                  : undefined
              }
              onPaneClick={() => {
                setEdgeMenu(null);
                flowHandlers.onPaneClick();
              }}
            >
              <EdgeCurveContextMenu
                menu={edgeMenu}
                onSelectCurve={(edgeId, curve) =>
                  onChange(patchSchemeEdgeLayout(scheme, edgeId, { curve }))
                }
                onClose={() => setEdgeMenu(null)}
              />
            </FlowCanvas>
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
