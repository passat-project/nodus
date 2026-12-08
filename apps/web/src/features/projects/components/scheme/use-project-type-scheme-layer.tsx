import { useCallback, useMemo, useRef, useState } from 'react';
import type { XYPosition } from '@xyflow/react';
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
import { remapSchemeTempWorkflowIds } from './scheme-connect-helpers.js';
import { buildProjectSchemeOverlayGraph, syncAreasFromFolderTree } from './scheme-graph-builder.js';
import {
  applyLocalCollapsedAreas,
  buildDefaultSchemeEdge,
  validateSchemeDraft,
} from './scheme-graph-helpers.js';
import type { SchemeSelection } from './scheme-inspector-area.js';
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

/**
 * Контроллер слоя схемы проекта поверх единого холста `RouteEditor` (ADR-0065 п. 4, #38 п. 1).
 *
 * Возвращает структуру `RouteEditorSchemeLayer` (без кросс-импорта `automation` ↔ `projects`, I6):
 * области папок, карточки работ, связи между статусами и карточками, вехи внутри `TransitionPanel`,
 * инструменты единого бара рамы и сохранение схемы (включая ремаппинг `new:*` после публикации).
 */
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
  const [selected, setSelected] = useState<SchemeSelection>(null);
  const [drag, setDrag] = useState<{ id: string; position: XYPosition } | null>(null);
  const [localCollapsed, setLocalCollapsed] = useState<Readonly<Record<string, boolean>>>({});

  // Сбрасываем состояние при смене типа или подтягиваем свежий серверный снимок, если черновик не трогали.
  if (type.id !== synced.typeId) {
    setSynced({ typeId: type.id, serverKey });
    setDraft(serverScheme);
    setSelected(null);
    setDrag(null);
    setLocalCollapsed({});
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
  const { facts: taskTypeFacts, loading: taskTypesLoading } = useSchemeTaskTypeFacts(
    processTypes,
    draft,
    type.id,
  );
  const effectiveScheme = useMemo(
    () => applyLocalCollapsedAreas(draft, readOnly, localCollapsed),
    [draft, readOnly, localCollapsed],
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

  const handleToggleCollapseArea = useCallback(
    (areaId: string) => {
      if (readOnly) {
        const cur = localCollapsed[areaId] ?? draft.areas.find((a) => a.id === areaId)?.collapsed;
        setLocalCollapsed((prev) => ({ ...prev, [areaId]: !cur }));
        return;
      }
      setDraft((prev) => ({
        ...prev,
        areas: prev.areas.map((a) => (a.id === areaId ? { ...a, collapsed: !a.collapsed } : a)),
      }));
    },
    [readOnly, localCollapsed, draft.areas],
  );

  const overlayGraph = useMemo(
    () =>
      buildProjectSchemeOverlayGraph({
        workflow,
        folderTree: type.folderTree,
        scheme: effectiveScheme,
        nodeKinds: kinds,
        processTypes,
        roles,
        problems,
        selectedId: selected,
        readOnly,
        canManageWorkflow,
        onToggleCollapseArea: handleToggleCollapseArea,
      }),
    [
      workflow,
      type.folderTree,
      effectiveScheme,
      kinds,
      processTypes,
      roles,
      problems,
      selected,
      readOnly,
      canManageWorkflow,
      handleToggleCollapseArea,
    ],
  );
  const displayedNodes = useMemo(
    () => applySchemeDragNodes(overlayGraph.nodes, drag),
    [overlayGraph.nodes, drag],
  );
  const milestoneSet = useMemo(
    () => new Set(draft.milestones.filter((m) => m.autoApply).map((m) => m.transitionId)),
    [draft.milestones],
  );
  const stageIds = useMemo(() => new Set(workflow?.stages.map((st) => st.id) ?? []), [workflow]);

  /** Сохраняет черновик схемы (подставляя реальные UUID из результата публикации маршрута). */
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

  const handleAddCard = useCallback(() => {
    if (readOnly) return;
    const nextCard = createNextSchemeCard(draft, activeTaskTypes, selected);
    if (!nextCard) return;
    setDraft((prev) => ({ ...prev, cards: [...prev.cards, nextCard] }));
    clearRouteSelection();
    setSelected({ kind: 'card', id: nextCard.id });
  }, [readOnly, draft, activeTaskTypes, selected, clearRouteSelection]);

  const handleAddEdge = useCallback(() => {
    if (readOnly || draft.edges.length >= PROJECT_SCHEME_LIMITS.edges) return;
    const nextEdge = buildDefaultSchemeEdge(draft, workflow);
    if (!nextEdge) return;
    setDraft((prev) => ({ ...prev, edges: [...prev.edges, nextEdge] }));
    clearRouteSelection();
    setSelected({ kind: 'edge', id: nextEdge.id });
  }, [readOnly, draft, workflow, clearRouteSelection]);

  const openTaskType = useCallback(
    (typeId: string) => void (canManageWorkflow && openCard({ kind: 'process-type', id: typeId })),
    [canManageWorkflow, openCard],
  );

  const overlay = useMemo(
    () =>
      buildSchemeCanvasOverlay({
        nodes: displayedNodes,
        edges: overlayGraph.edges,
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
      }),
    [
      displayedNodes,
      overlayGraph.edges,
      draft,
      workflow,
      milestoneSet,
      stageIds,
      readOnly,
      canManageWorkflow,
      openTaskType,
    ],
  );

  const extraProblems = useMemo(
    () => mapSchemeProblemsToBarItems(problems, draft, clearRouteSelection, setSelected),
    [problems, draft, clearRouteSelection],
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
        setSelected,
      }),
    [draft, workflow, readOnly, canManageWorkflow, clearRouteSelection],
  );

  return {
    overlay,
    extraTools: !readOnly ? (
      <SchemeLayerBarTools
        canAddCard={activeTaskTypes.length > 0 && draft.cards.length < PROJECT_SCHEME_LIMITS.cards}
        canAddEdge={canAddSchemeEdge(draft, workflow)}
        canSyncAreas={Boolean(type.folderTree?.length)}
        onAddCard={handleAddCard}
        onAddEdge={handleAddEdge}
        onSyncAreas={() =>
          !readOnly && setDraft((prev) => syncAreasFromFolderTree(prev, type.folderTree))
        }
      />
    ) : null,
    extraProblems,
    dirty,
    saving: updateType.isPending,
    inspector: selected ? (
      <SchemeLayerInspector
        selected={selected}
        scheme={effectiveScheme}
        workflow={workflow}
        folderTree={type.folderTree}
        nodeKinds={kinds}
        processTypes={processTypes}
        roles={roles}
        readOnly={readOnly}
        canManageWorkflow={canManageWorkflow}
        onChange={setDraft}
        onToggleCollapseArea={handleToggleCollapseArea}
        onOpenTaskType={openTaskType}
        onClose={() => setSelected(null)}
      />
    ) : null,
    renderTransitionExtra,
    onSaveSchemeOnly: () => saveScheme(),
    onSaveAfterPublish: (result?: PublishWorkflowResult) => saveScheme(result),
    onDiscardScheme: () => setDraft(serverScheme),
  };
}
