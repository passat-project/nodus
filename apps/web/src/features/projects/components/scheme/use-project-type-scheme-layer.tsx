import { useCallback, useMemo, useRef, useState } from 'react';
import {
  Permission,
  PROJECT_SCHEME_LIMITS,
  projectSchemeOf,
  type NodeKind,
  type ProjectSchemeDocument,
  type ProjectType,
  type PublishWorkflowResult,
  type WorkflowDocument,
} from '@nodus/contracts';

import { useOpenCard } from '../../../../app/shell/use-card-stack.js';
import { useAliveProcessTypes } from '../../../../shared/api/process-types-api.js';
import { useAuthStore } from '../../../../shared/auth-store.js';
import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import { useUpdateProjectType } from '../../api/project-catalog-mutations.js';
import { useProjectTypeRoles } from '../../api/project-type-roles.js';
import { useSchemeTaskTypeFacts } from '../../api/project-scheme.js';
import { resolveCardDragDropAreaId } from './scheme-area-geometry.js';
import { patchSchemeEdgeLayout, remapSchemeTempWorkflowIds } from './scheme-connect-helpers.js';
import { buildProjectSchemeOverlayGraph, syncAreasFromFolderTree } from './scheme-graph-builder.js';
import {
  applyLocalCollapsedAreas,
  buildDefaultSchemeEdge,
  validateSchemeDraft,
} from './scheme-graph-helpers.js';
import {
  applySchemeDragNodes,
  buildSchemeCanvasOverlay,
  canAddSchemeEdge,
  createNextSchemeCard,
  mapSchemeProblemsToBarItems,
} from './scheme-layer-helpers.js';
import {
  renderSchemeTransitionMilestone,
  SchemeLayerBarTools,
  SchemeLayerInspector,
} from './scheme-layer-tools.js';
import { useSchemeCanvasUiState } from './use-scheme-canvas-state.js';

/** Контроллер слоя схемы проекта поверх единого холста `RouteEditor` (ADR-0065 п. 4). */
export function useProjectTypeSchemeLayer({
  type,
  kinds,
  canSetup,
  workflow,
  clearRouteSelection,
}: {
  type: ProjectType;
  kinds: readonly NodeKind[];
  canSetup: boolean;
  workflow: WorkflowDocument | null;
  clearRouteSelection: () => void;
}) {
  const openCard = useOpenCard();
  const canManageWorkflow =
    useAuthStore((st) => st.user?.permissions)?.includes(Permission.WORKFLOW_MANAGE) ?? false;
  const readOnly = !canSetup;
  const processTypesQuery = useAliveProcessTypes();
  const rolesQuery = useProjectTypeRoles(type.id);
  const fieldDefsQuery = useCustomFieldDefinitions();
  const updateType = useUpdateProjectType();
  const submittingRef = useRef(false);

  const serverScheme = useMemo(() => projectSchemeOf(type.scheme), [type.scheme]);
  const serverKey = useMemo(() => JSON.stringify(serverScheme), [serverScheme]);
  const [draft, setDraft] = useState<ProjectSchemeDocument>(serverScheme);
  const [synced, setSynced] = useState({ typeId: type.id, serverKey });
  const uiState = useSchemeCanvasUiState({ readOnly, scheme: draft, onUpdateScheme: setDraft });

  if (type.id !== synced.typeId) {
    setSynced({ typeId: type.id, serverKey });
    setDraft(serverScheme);
    uiState.resetUiState();
  } else if (serverKey !== synced.serverKey) {
    const untouched = JSON.stringify(draft) === synced.serverKey;
    setSynced({ typeId: type.id, serverKey });
    if (untouched) setDraft(serverScheme);
  }

  const processTypes = useMemo(() => processTypesQuery.data ?? [], [processTypesQuery.data]);
  const roles = useMemo(() => rolesQuery.data ?? type.roles ?? [], [rolesQuery.data, type.roles]);
  const fieldDefs = useMemo(() => fieldDefsQuery.data ?? [], [fieldDefsQuery.data]);
  const activeTaskTypes = useMemo(
    () => processTypes.filter((t) => t.category === 'task' && t.archivedAt === null),
    [processTypes],
  );
  const {
    facts: taskTypeFacts,
    stagesByTypeId,
    loading: taskTypesLoading,
  } = useSchemeTaskTypeFacts(processTypes, draft, type.id);
  const stageCountByTypeId = useMemo(
    () => new Map([...(stagesByTypeId?.entries() ?? [])].map(([k, v]) => [k, v.length] as const)),
    [stagesByTypeId],
  );
  const effectiveScheme = useMemo(
    () => applyLocalCollapsedAreas(draft, readOnly, uiState.localCollapsed),
    [draft, readOnly, uiState.localCollapsed],
  );
  const dirty = useMemo(() => JSON.stringify(draft) !== serverKey, [draft, serverKey]);

  const problems = useMemo(
    () =>
      validateSchemeDraft({
        scheme: draft,
        workflow,
        folderTree: type.folderTree,
        roles,
        nodeKinds: kinds,
        taskTypeFacts,
        fieldDefs,
        loading: taskTypesLoading || fieldDefsQuery.isPending,
      }),
    [
      draft,
      workflow,
      type.folderTree,
      roles,
      kinds,
      taskTypeFacts,
      fieldDefs,
      taskTypesLoading,
      fieldDefsQuery.isPending,
    ],
  );

  const dropTargetAreaId = resolveCardDragDropAreaId({
    scheme: effectiveScheme,
    drag: uiState.drag,
    expandedCardIds: uiState.expandedCardIds,
    stageCountByTypeId,
  });

  const overlayGraph = buildProjectSchemeOverlayGraph({
    workflow,
    folderTree: type.folderTree,
    scheme: effectiveScheme,
    nodeKinds: kinds,
    processTypes,
    roles,
    problems,
    selectedId: uiState.selected,
    readOnly,
    canManageWorkflow,
    editingAreaId: uiState.editingAreaId,
    dropTargetAreaId,
    expandedCardIds: uiState.expandedCardIds,
    stagesByTypeId,
    onToggleCollapseArea: uiState.toggleCollapseArea,
    onToggleCardStages: uiState.toggleCardStages,
    onSelectEdge: (edgeId) => {
      clearRouteSelection();
      uiState.setContextMenu(null);
      uiState.setEditingAreaId(null);
      uiState.setSelected({ kind: 'edge', id: edgeId });
    },
    onEdgeLabelT: !readOnly
      ? (edgeId, labelT) => setDraft((prev) => patchSchemeEdgeLayout(prev, edgeId, { labelT }))
      : undefined,
    onEdgeBend: !readOnly
      ? (edgeId, param, value) =>
          setDraft((prev) => patchSchemeEdgeLayout(prev, edgeId, { [param]: value }))
      : undefined,
    onEdgeWaypoints: !readOnly
      ? (edgeId, waypoints) =>
          setDraft((prev) => patchSchemeEdgeLayout(prev, edgeId, { waypoints }))
      : undefined,
  });
  const displayedNodes = applySchemeDragNodes(overlayGraph.nodes, uiState.drag);

  const saveScheme = useCallback(
    (publishResult?: PublishWorkflowResult) => {
      if (readOnly || submittingRef.current || updateType.isPending) return;
      submittingRef.current = true;
      const payload = remapSchemeTempWorkflowIds(draft, publishResult?.createdIds);
      if (publishResult?.createdIds) setDraft(payload);
      updateType.mutate(
        { id: type.id, scheme: payload },
        {
          onSuccess: (updated) => {
            const next = projectSchemeOf(updated.scheme);
            setDraft(next);
            setSynced({ typeId: type.id, serverKey: JSON.stringify(next) });
          },
          onSettled: () => void (submittingRef.current = false),
        },
      );
    },
    [readOnly, draft, type.id, updateType],
  );

  const openTaskType = useCallback(
    (typeId: string) => void (canManageWorkflow && openCard({ kind: 'process-type', id: typeId })),
    [canManageWorkflow, openCard],
  );

  const overlay = buildSchemeCanvasOverlay({
    nodes: displayedNodes,
    edges: overlayGraph.edges,
    stagePorts: overlayGraph.stagePorts,
    selectedStagePorts: overlayGraph.selectedStagePorts,
    draft,
    workflow,
    milestoneSet: new Set(draft.milestones.filter((m) => m.autoApply).map((m) => m.transitionId)),
    stageIds: new Set(workflow?.stages.map((st) => st.id) ?? []),
    editingAreaId: uiState.editingAreaId,
    expandedCardIds: uiState.expandedCardIds,
    stageCountByTypeId,
    readOnly,
    canManageWorkflow,
    setDrag: uiState.setDrag,
    setDraft,
    setSelected: uiState.setSelected,
    setEditingAreaId: uiState.setEditingAreaId,
    setContextMenu: uiState.setContextMenu,
    openTaskType,
  });

  const extraProblems = useMemo(
    () => mapSchemeProblemsToBarItems(problems, draft, clearRouteSelection, uiState.setSelected),
    [problems, draft, clearRouteSelection, uiState.setSelected],
  );

  const renderTransitionExtra = useCallback(
    (transitionId: string) =>
      renderSchemeTransitionMilestone({
        transitionId,
        draft,
        workflow,
        readOnly,
        canManageWorkflow,
        setDraft,
        clearRouteSelection,
        setSelected: uiState.setSelected,
      }),
    [draft, workflow, readOnly, canManageWorkflow, clearRouteSelection, uiState.setSelected],
  );

  return {
    overlay,
    extraTools: !readOnly ? (
      <SchemeLayerBarTools
        canAddCard={activeTaskTypes.length > 0 && draft.cards.length < PROJECT_SCHEME_LIMITS.cards}
        canAddEdge={canAddSchemeEdge(draft, workflow)}
        canSyncAreas={Boolean(type.folderTree?.length)}
        onAddCard={() => {
          const nextCard = createNextSchemeCard(
            draft,
            activeTaskTypes,
            uiState.selected,
            uiState.editingAreaId,
          );
          if (!nextCard) return;
          setDraft((prev) => ({ ...prev, cards: [...prev.cards, nextCard] }));
          clearRouteSelection();
          if (nextCard.areaId) uiState.setEditingAreaId(nextCard.areaId);
          uiState.setSelected({ kind: 'card', id: nextCard.id });
        }}
        onAddEdge={() => {
          const nextEdge = buildDefaultSchemeEdge(draft, workflow);
          if (!nextEdge) return;
          setDraft((prev) => ({ ...prev, edges: [...prev.edges, nextEdge] }));
          clearRouteSelection();
          uiState.setSelected({ kind: 'edge', id: nextEdge.id });
        }}
        onSyncAreas={() => setDraft((prev) => syncAreasFromFolderTree(prev, type.folderTree))}
      />
    ) : null,
    extraProblems,
    dirty,
    saving: updateType.isPending,
    inspector:
      uiState.selected || uiState.contextMenu ? (
        <SchemeLayerInspector
          selected={uiState.selected}
          contextMenu={uiState.contextMenu}
          editingAreaId={uiState.editingAreaId}
          scheme={effectiveScheme}
          workflow={workflow}
          folderTree={type.folderTree}
          nodeKinds={kinds}
          processTypes={processTypes}
          roles={roles}
          readOnly={readOnly}
          canManageWorkflow={canManageWorkflow}
          onChange={setDraft}
          onToggleCollapseArea={uiState.toggleCollapseArea}
          onToggleEditArea={uiState.toggleEditArea}
          onOpenTaskType={openTaskType}
          onClose={() => {
            uiState.setSelected(null);
            uiState.setEditingAreaId(null);
          }}
          onCloseMenu={() => uiState.setContextMenu(null)}
        />
      ) : null,
    renderTransitionExtra,
    onSaveSchemeOnly: () => saveScheme(),
    onSaveAfterPublish: (result?: PublishWorkflowResult) => saveScheme(result),
    onDiscardScheme: () => setDraft(serverScheme),
  };
}
