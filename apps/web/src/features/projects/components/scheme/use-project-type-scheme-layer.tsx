import { useCallback, useMemo, useRef, useState } from 'react';
import type { XYPosition } from '@xyflow/react';
import {
  Permission,
  PROJECT_SCHEME_LIMITS,
  projectSchemeOf,
  ui,
  type NodeKind,
  type ProjectSchemeDocument,
  type ProjectType,
  type WorkflowDocument,
} from '@nodus/contracts';

import { useOpenCard } from '../../../../app/shell/use-card-stack.js';
import { useAliveProcessTypes } from '../../../../shared/api/process-types-api.js';
import { useAuthStore } from '../../../../shared/auth-store.js';
import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import { useUpdateProjectType } from '../../api/project-catalog-mutations.js';
import { useProjectTypeRoles } from '../../api/project-type-roles.js';
import { useSchemeTaskTypeFacts } from '../../api/project-scheme.js';
import {
  buildProjectSchemeOverlayGraph,
  defaultCardForType,
  syncAreasFromFolderTree,
} from './scheme-graph-builder.js';
import {
  applyLocalCollapsedAreas,
  buildDefaultSchemeEdge,
  validateSchemeDraft,
} from './scheme-graph-helpers.js';
import { SchemeInspectorHost, type SchemeSelection } from './scheme-inspector-area.js';
import { buildSchemeCanvasOverlay, SchemeLayerBarTools } from './scheme-layer-tools.js';
import { SchemeMilestoneSection } from './scheme-milestone-section.js';

/**
 * Контроллер слоя схемы проекта поверх единого холста `RouteEditor` (ADR-0065 п. 4, #38 п. 1).
 *
 * Возвращает ровно ту структуру, которую принимает `RouteEditor.schemeLayer` (структурная
 * типизация без кросс-импорта `features/automation` ↔ `features/projects`, инвариант I6):
 * области папок, карточки работ, связи между статусами и карточками, вехи внутри
 * `TransitionPanel`, инструменты единого бара рамы и сохранение схемы вместе с публикацией.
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
  /** Живой черновик маршрута статусов из редактора — связи и вехи сразу видят новые статусы. */
  workflow: WorkflowDocument | null;
  /** Снять выделение статуса/перехода в редакторе маршрута при выборе элемента схемы. */
  clearRouteSelection: () => void;
}) {
  const s = ui.projectScheme.scheme;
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
  const [syncedTypeId, setSyncedTypeId] = useState(type.id);
  const [selected, setSelected] = useState<SchemeSelection>(null);
  const [drag, setDrag] = useState<{ id: string; position: XYPosition } | null>(null);
  const [localCollapsed, setLocalCollapsed] = useState<Readonly<Record<string, boolean>>>({});

  if (type.id !== syncedTypeId) {
    setSyncedTypeId(type.id);
    setDraft(serverScheme);
    setSelected(null);
    setDrag(null);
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
        const current =
          localCollapsed[areaId] ?? draft.areas.find((a) => a.id === areaId)?.collapsed ?? false;
        setLocalCollapsed((prev) => ({ ...prev, [areaId]: !current }));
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
    () =>
      drag
        ? overlayGraph.nodes.map((n) => (n.id === drag.id ? { ...n, position: drag.position } : n))
        : overlayGraph.nodes,
    [overlayGraph.nodes, drag],
  );

  const milestoneSet = useMemo(
    () => new Set(draft.milestones.filter((m) => m.autoApply).map((m) => m.transitionId)),
    [draft.milestones],
  );
  const stageIds = useMemo(() => new Set(workflow?.stages.map((st) => st.id) ?? []), [workflow]);

  const saveScheme = useCallback(() => {
    if (submittingRef.current || updateType.isPending) return;
    submittingRef.current = true;
    updateType.mutate(
      { id: type.id, scheme: draft },
      {
        onSuccess: (updated) => setDraft(projectSchemeOf(updated.scheme)),
        onSettled: () => {
          submittingRef.current = false;
        },
      },
    );
  }, [draft, type.id, updateType]);

  const handleAddCard = useCallback(() => {
    if (readOnly || draft.cards.length >= PROJECT_SCHEME_LIMITS.cards) return;
    const firstType = activeTaskTypes[0];
    if (!firstType) return;
    const areaId = selected?.kind === 'area' ? selected.id : (draft.areas[0]?.id ?? null);
    const areaCards = draft.cards.filter((c) => c.areaId === areaId).length;
    const nextCard = defaultCardForType({ areaId, taskType: firstType, existingCount: areaCards });
    setDraft((prev) => ({ ...prev, cards: [...prev.cards, nextCard] }));
    clearRouteSelection();
    setSelected({ kind: 'card', id: nextCard.id });
  }, [readOnly, draft.cards, draft.areas, activeTaskTypes, selected, clearRouteSelection]);

  const handleAddEdge = useCallback(() => {
    if (readOnly || draft.edges.length >= PROJECT_SCHEME_LIMITS.edges) return;
    const nextEdge = buildDefaultSchemeEdge(draft, workflow);
    if (!nextEdge) return;
    setDraft((prev) => ({ ...prev, edges: [...prev.edges, nextEdge] }));
    clearRouteSelection();
    setSelected({ kind: 'edge', id: nextEdge.id });
  }, [readOnly, draft, workflow, clearRouteSelection]);

  const handleSyncAreas = useCallback(() => {
    if (!readOnly) setDraft((prev) => syncAreasFromFolderTree(prev, type.folderTree));
  }, [readOnly, type.folderTree]);

  const openTaskType = useCallback(
    (typeId: string) => {
      if (canManageWorkflow) openCard({ kind: 'process-type', id: typeId });
    },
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
    () =>
      problems.map((p, idx) => ({
        id: `scheme:${p.code}:${p.elementId ?? idx}`,
        severity: p.severity,
        message: s.problems[p.code] ?? p.code,
        onSelect: () => {
          if (!p.elementId) return;
          clearRouteSelection();
          if (draft.cards.some((c) => c.id === p.elementId))
            setSelected({ kind: 'card', id: p.elementId });
          else if (draft.edges.some((e) => e.id === p.elementId))
            setSelected({ kind: 'edge', id: p.elementId });
          else if (draft.areas.some((a) => a.id === p.elementId))
            setSelected({ kind: 'area', id: p.elementId });
        },
      })),
    [problems, s.problems, clearRouteSelection, draft.cards, draft.edges, draft.areas],
  );

  const renderTransitionExtra = useCallback(
    (transitionId: string) => (
      <SchemeMilestoneSection
        transitionId={transitionId}
        scheme={draft}
        workflow={workflow}
        readOnly={readOnly}
        canToggleAuto={canSetup}
        onToggleAuto={(autoApply) => {
          setDraft((prev) => {
            const rest = prev.milestones.filter((m) => m.transitionId !== transitionId);
            return {
              ...prev,
              milestones: autoApply ? [...rest, { transitionId, autoApply: true }] : rest,
            };
          });
        }}
        onSelectEdge={(edgeId) => {
          clearRouteSelection();
          setSelected({ kind: 'edge', id: edgeId });
        }}
      />
    ),
    [draft, workflow, readOnly, canSetup, clearRouteSelection],
  );

  return {
    overlay,
    extraTools: !readOnly ? (
      <SchemeLayerBarTools
        canAddCard={activeTaskTypes.length > 0 && draft.cards.length < PROJECT_SCHEME_LIMITS.cards}
        canAddEdge={
          draft.edges.length < PROJECT_SCHEME_LIMITS.edges &&
          (draft.cards.length >= 2 ||
            (draft.cards.length === 1 && (workflow?.transitions.length ?? 0) > 0))
        }
        canSyncAreas={Boolean(type.folderTree && type.folderTree.length > 0)}
        onAddCard={handleAddCard}
        onAddEdge={handleAddEdge}
        onSyncAreas={handleSyncAreas}
      />
    ) : null,
    extraProblems,
    dirty,
    saving: updateType.isPending,
    inspector: selected ? (
      <SchemeInspectorHost
        selected={selected}
        scheme={effectiveScheme}
        workflow={workflow}
        folderTree={type.folderTree}
        nodeKinds={kinds}
        processTypes={processTypes}
        roles={roles}
        readOnly={readOnly}
        canManageWorkflow={canManageWorkflow}
        completedCardIds={[]}
        firedCardIds={[]}
        firedEdgeIds={[]}
        onChange={setDraft}
        onToggleCollapseArea={handleToggleCollapseArea}
        onOpenTaskType={openTaskType}
        onClose={() => setSelected(null)}
      />
    ) : null,
    renderTransitionExtra,
    onSaveSchemeOnly: saveScheme,
    onSaveAfterPublish: saveScheme,
    onDiscardScheme: () => setDraft(serverScheme),
  };
}
