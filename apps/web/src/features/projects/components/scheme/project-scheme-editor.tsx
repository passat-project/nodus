import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ReactFlowProvider,
  type Connection,
  type EdgeTypes,
  type Node,
  type NodeTypes,
  type OnNodeDrag,
} from '@xyflow/react';
import { PROJECT_SCHEME_LIMITS } from '@nodus/contracts';

import { useOpenCard } from '../../../../app/shell/use-card-stack.js';
import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import { FlowCanvas } from '../../../../shared/flow/flow-canvas.js';
import { useSchemeTaskTypeFacts } from '../../api/project-scheme.js';
import { SchemeEdge } from './scheme-edge.js';
import { SchemeEditorToolbar } from './scheme-editor-toolbar.js';
import {
  buildProjectSchemeFlowGraph,
  defaultCardForType,
  syncAreasFromFolderTree,
} from './scheme-graph-builder.js';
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
import { ui } from '@nodus/contracts';
import { toast } from 'sonner';
import { SchemeInspectorHost, type SchemeSelection } from './scheme-inspector-area.js';
import { SchemeFolderAreaNode, SchemeWorkCardNode } from './scheme-nodes.js';

/** Дополнительные типы узлов React Flow для областей папок и карточек работ. */
const EXTRA_NODE_TYPES: NodeTypes = {
  scheme_area: SchemeFolderAreaNode,
  scheme_card: SchemeWorkCardNode,
};
/** Дополнительный тип ребра React Flow для связей «сама» и «по кнопке». */
const EXTRA_EDGE_TYPES: EdgeTypes = { scheme_edge: SchemeEdge };

/**
 * Единый интерактивный холст схемы проекта на движке `shared/flow` (#38 п.1, п.15):
 * отображает статусы/переходы проекта, области папок, карточки работ, связи и вехи.
 */
export function ProjectSchemeEditor({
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
  currentStageId,
  passedStageIds = [],
  completedCardIds = [],
  firedCardIds = [],
  firedEdgeIds = [],
  onChange,
  onSave,
  onErrorCountChange,
  showSaveButton = true,
  leading,
}: ProjectSchemeEditorProps) {
  const openCard = useOpenCard();
  const [selected, setSelected] = useState<SchemeSelection>(null);
  const [drag, setDrag] = useState<{ id: string; position: { x: number; y: number } } | null>(null);
  const [localCollapsed, setLocalCollapsed] = useState<Readonly<Record<string, boolean>>>({});
  const fieldDefsQuery = useCustomFieldDefinitions();
  const fieldDefs = useMemo(() => fieldDefsQuery.data ?? [], [fieldDefsQuery.data]);
  const activeTaskTypes = useMemo(
    () => processTypes.filter((t) => t.category === 'task' && t.archivedAt === null),
    [processTypes],
  );
  const { facts: taskTypeFacts, loading: taskTypesLoading } = useSchemeTaskTypeFacts(
    processTypes,
    scheme,
    projectTypeId,
  );
  const effectiveScheme = useMemo(
    () => applyLocalCollapsedAreas(scheme, readOnly, localCollapsed),
    [scheme, readOnly, localCollapsed],
  );

  const problems = useMemo(
    () =>
      validateSchemeDraft({
        scheme,
        workflow,
        folderTree,
        roles,
        nodeKinds,
        taskTypeFacts,
        fieldDefs,
        loading: taskTypesLoading || fieldDefsQuery.isPending,
      }),
    [
      scheme,
      workflow,
      folderTree,
      roles,
      nodeKinds,
      taskTypeFacts,
      fieldDefs,
      taskTypesLoading,
      fieldDefsQuery.isPending,
    ],
  );

  const errorProblems = useMemo(() => problems.filter((p) => p.severity === 'error'), [problems]);
  const warningProblems = useMemo(
    () => problems.filter((p) => p.severity === 'warning'),
    [problems],
  );
  useEffect(() => {
    onErrorCountChange?.(errorProblems.length);
  }, [errorProblems.length, onErrorCountChange]);

  /** Сворачивает или разворачивает область папок на холсте (в `readOnly` — только локально). */
  const handleToggleCollapseArea = useCallback(
    (areaId: string) => {
      if (readOnly) {
        const cur = localCollapsed[areaId] ?? scheme.areas.find((a) => a.id === areaId)?.collapsed;
        setLocalCollapsed((prev) => ({ ...prev, [areaId]: !cur }));
        return;
      }
      onChange({
        ...scheme,
        areas: scheme.areas.map((a) => (a.id === areaId ? { ...a, collapsed: !a.collapsed } : a)),
      });
    },
    [readOnly, localCollapsed, scheme, onChange],
  );

  const graph = useMemo(
    () =>
      buildProjectSchemeFlowGraph({
        workflow,
        folderTree,
        scheme: effectiveScheme,
        nodeKinds,
        processTypes,
        roles,
        problems,
        selectedId: selected,
        readOnly,
        canManageWorkflow,
        currentStageId,
        passedStageIds,
        completedCardIds,
        firedCardIds,
        firedEdgeIds,
        onToggleCollapseArea: handleToggleCollapseArea,
      }),
    [
      workflow,
      folderTree,
      effectiveScheme,
      nodeKinds,
      processTypes,
      roles,
      problems,
      selected,
      readOnly,
      canManageWorkflow,
      currentStageId,
      passedStageIds,
      completedCardIds,
      firedCardIds,
      firedEdgeIds,
      handleToggleCollapseArea,
    ],
  );

  /** Узлы с наложенной позицией активного перетаскивания (контролируемый FlowCanvas). */
  const displayedNodes = useMemo(
    () =>
      drag
        ? graph.nodes.map((n) => (n.id === drag.id ? { ...n, position: drag.position } : n))
        : graph.nodes,
    [graph.nodes, drag],
  );

  /** Обработчики добавления/перетягивания элементов автономного холста схемы проекта. */
  const handleAddCard = () => {
    if (readOnly || scheme.cards.length >= PROJECT_SCHEME_LIMITS.cards || !activeTaskTypes[0])
      return;
    const areaId = selected?.kind === 'area' ? selected.id : (scheme.areas[0]?.id ?? null);
    const nextCard = defaultCardForType({
      areaId,
      taskType: activeTaskTypes[0],
      existingCount: scheme.cards.filter((c) => c.areaId === areaId).length,
    });
    onChange({ ...scheme, cards: [...scheme.cards, nextCard] });
    setSelected({ kind: 'card', id: nextCard.id });
  };
  const handleAddEdge = () => {
    if (readOnly || scheme.edges.length >= PROJECT_SCHEME_LIMITS.edges) return;
    const nextEdge = buildDefaultSchemeEdge(scheme, workflow);
    if (!nextEdge) return;
    onChange({ ...scheme, edges: [...scheme.edges, nextEdge] });
    setSelected({ kind: 'edge', id: nextEdge.id });
  };
  const handleConnect = (conn: Connection) => {
    if (readOnly || scheme.edges.length >= PROJECT_SCHEME_LIMITS.edges) return;
    const res = buildConnectedSchemeEdge(conn.source, conn.target, workflow);
    if (!res) return;
    if ('reason' in res)
      return void toast.info(ui.projectScheme.scheme.milestoneNoIncomingTransition);
    onChange({ ...scheme, edges: [...scheme.edges, res.edge] });
    setSelected({ kind: 'edge', id: res.edge.id });
  };
  const handleNodeDrag: OnNodeDrag<Node> = (_e, n) => {
    if (!readOnly) setDrag({ id: n.id, position: { x: n.position.x, y: n.position.y } });
  };
  const handleNodeDragStop: OnNodeDrag<Node> = (_e, n) => {
    setDrag(null);
    if (readOnly) return;
    const pos = { x: Math.round(n.position.x), y: Math.round(n.position.y) };
    const next = applySchemeNodePosition(scheme, n.id, pos);
    if (next) onChange(next);
  };
  /** По двойному клику на карточке открывает маршрут её типа задачи (только при `WORKFLOW_MANAGE`). */
  const handleNodeDoubleClick = (_e: React.MouseEvent, node: Node) => {
    if (!canManageWorkflow || !node.id.startsWith('card:')) return;
    const card = scheme.cards.find((c) => c.id === node.id.slice(5));
    if (card) openCard({ kind: 'process-type', id: card.typeId });
  };
  const protectedAreaIds = useMemo(
    () => collectProtectedAreaIds(scheme, firedCardIds),
    [scheme, firedCardIds],
  );
  const canAddCard =
    activeTaskTypes.length > 0 && scheme.cards.length < PROJECT_SCHEME_LIMITS.cards;
  const canAddEdge =
    scheme.edges.length < PROJECT_SCHEME_LIMITS.edges &&
    (scheme.cards.length >= 2 ||
      (scheme.cards.length === 1 && (workflow?.transitions.length ?? 0) > 0));

  return (
    <ReactFlowProvider>
      <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
        <SchemeEditorToolbar
          leading={leading}
          readOnly={readOnly}
          canAddCard={canAddCard}
          canAddEdge={canAddEdge}
          canSyncAreas={Boolean(folderTree && folderTree.length > 0)}
          errorProblems={errorProblems}
          warningProblems={warningProblems}
          showSaveButton={showSaveButton}
          dirty={dirty}
          saving={saving}
          onAddCard={handleAddCard}
          onAddEdge={handleAddEdge}
          onSyncAreas={() => {
            if (!readOnly) onChange(syncAreasFromFolderTree(scheme, folderTree, protectedAreaIds));
          }}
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
              onNodeDrag={handleNodeDrag}
              onNodeDragStop={handleNodeDragStop}
              onNodeClick={(_e, n) => setSelected(resolveSchemeNodeSelection(n.id))}
              onNodeDoubleClick={handleNodeDoubleClick}
              onEdgeClick={(_e, edge) => {
                const next = resolveSchemeEdgeSelection(edge.id, workflow);
                if (next) setSelected(next);
              }}
              onPaneClick={() => setSelected(null)}
            />
          </div>
          <SchemeInspectorHost
            selected={selected}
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
            onChange={onChange}
            onToggleCollapseArea={handleToggleCollapseArea}
            onOpenTaskType={(typeId) => {
              if (canManageWorkflow) openCard({ kind: 'process-type', id: typeId });
            }}
            onClose={() => setSelected(null)}
          />
        </div>
      </div>
    </ReactFlowProvider>
  );
}
