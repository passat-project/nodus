import { useCallback, useMemo, useState, type ReactNode } from 'react';
import {
  ReactFlowProvider,
  type Connection,
  type Edge,
  type EdgeTypes,
  type Node,
  type NodeTypes,
  type OnNodeDrag,
} from '@xyflow/react';
import {
  checkProjectScheme,
  type FolderTreeNode,
  type NodeKind,
  type ProcessType,
  type ProjectSchemeDocument,
  type ProjectSchemeProblem,
  type ProjectTypeRole,
  type WorkflowDocument,
} from '@nodus/contracts';

import { useOpenCard } from '../../../../app/shell/use-card-stack.js';
import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import { FlowCanvas } from '../../../../shared/flow/flow-canvas.js';
import { useSchemeTaskTypeFacts } from '../../api/project-scheme.js';
import { SchemeEdge } from './scheme-edge.js';
import { SchemeEditorToolbar } from './scheme-editor-toolbar.js';
import {
  buildProjectSchemeFlowGraph,
  createSchemeElementId,
  defaultCardForType,
  syncAreasFromFolderTree,
} from './scheme-graph-builder.js';
import { SchemeInspectorHost, type SchemeSelection } from './scheme-inspector-area.js';
import { SchemeFolderAreaNode, SchemeWorkCardNode } from './scheme-nodes.js';

const EXTRA_NODE_TYPES: NodeTypes = {
  scheme_area: SchemeFolderAreaNode,
  scheme_card: SchemeWorkCardNode,
};
const EXTRA_EDGE_TYPES: EdgeTypes = { scheme_edge: SchemeEdge };

/**
 * Единый интерактивный холст схемы проекта на движке `shared/flow` (#38 п.1, п.15):
 * отображает статусы/переходы проекта, области папок по дереву, карточки работ, связи и вехи.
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
  dirty,
  saving,
  currentStageId,
  passedStageIds = [],
  completedCardIds = [],
  firedCardIds = [],
  firedEdgeIds = [],
  onChange,
  onSave,
  showSaveButton = true,
  leading,
}: {
  fitKey: string;
  /** Идентификатор типа проекта для проверки разрешённых типов задач. */
  projectTypeId?: string | null;
  workflow: WorkflowDocument | null;
  folderTree: readonly FolderTreeNode[] | null | undefined;
  scheme: ProjectSchemeDocument;
  nodeKinds: readonly NodeKind[];
  processTypes: readonly ProcessType[];
  roles: readonly ProjectTypeRole[];
  readOnly: boolean;
  dirty: boolean;
  saving?: boolean;
  currentStageId?: string | null;
  passedStageIds?: readonly string[];
  completedCardIds?: readonly string[];
  firedCardIds?: readonly string[];
  firedEdgeIds?: readonly string[];
  onChange: (next: ProjectSchemeDocument) => void;
  onSave?: () => void;
  showSaveButton?: boolean;
  /** Левый слот тулбара (например, переключатель режимов схемы типа). */
  leading?: ReactNode;
}) {
  const openCard = useOpenCard();
  const [selected, setSelected] = useState<SchemeSelection>(null);
  const { data: fieldDefs = [] } = useCustomFieldDefinitions();

  const activeTaskTypes = useMemo(
    () => processTypes.filter((t) => t.category === 'task' && t.archivedAt === null),
    [processTypes],
  );
  const taskTypeFacts = useSchemeTaskTypeFacts(processTypes, scheme, projectTypeId);

  // Живая проверка схемы `checkProjectScheme` (#38 п.18).
  const problems = useMemo<ProjectSchemeProblem[]>(() => {
    if (!workflow) return [];
    return checkProjectScheme(scheme, {
      folderTree: folderTree ?? null,
      roles,
      projectStages: workflow.stages.map((st) => ({ id: st.id, isInitial: st.isInitial })),
      projectTransitions: workflow.transitions.map((tr) => ({
        id: tr.id,
        fromStageId: tr.fromStageId,
        toStageId: tr.toStageId,
      })),
      projectActionIds: new Set((workflow.actions ?? []).map((a) => a.id)),
      folderActionIdsByKind: new Map(
        nodeKinds.map((k) => [k.id, new Set((k.actions ?? []).map((a) => a.id))] as const),
      ),
      taskTypes: taskTypeFacts,
      activeFieldIds: new Set(fieldDefs.map((d) => d.id)),
      activeFieldNumbers: new Set(fieldDefs.map((d) => d.number)),
    });
  }, [scheme, workflow, folderTree, roles, nodeKinds, fieldDefs, taskTypeFacts]);

  const errorProblems = useMemo(() => problems.filter((p) => p.severity === 'error'), [problems]);

  const handleToggleCollapseArea = useCallback(
    (areaId: string) => {
      onChange({
        ...scheme,
        areas: scheme.areas.map((a) => (a.id === areaId ? { ...a, collapsed: !a.collapsed } : a)),
      });
    },
    [scheme, onChange],
  );

  const graph = useMemo(
    () =>
      buildProjectSchemeFlowGraph({
        workflow,
        folderTree,
        scheme,
        nodeKinds,
        processTypes,
        roles,
        problems,
        selectedId: selected,
        readOnly,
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
      scheme,
      nodeKinds,
      processTypes,
      roles,
      problems,
      selected,
      readOnly,
      currentStageId,
      passedStageIds,
      completedCardIds,
      firedCardIds,
      firedEdgeIds,
      handleToggleCollapseArea,
    ],
  );

  const handleAddCard = () => {
    const firstType = activeTaskTypes[0];
    if (!firstType) return;
    const areaId = selected?.kind === 'area' ? selected.id : (scheme.areas[0]?.id ?? null);
    const areaCards = scheme.cards.filter((c) => c.areaId === areaId).length;
    const nextCard = defaultCardForType({ areaId, taskType: firstType, existingCount: areaCards });
    onChange({ ...scheme, cards: [...scheme.cards, nextCard] });
    setSelected({ kind: 'card', id: nextCard.id });
  };

  const handleAddEdge = () => {
    const src = scheme.cards[0];
    const dst = scheme.cards[1] ?? scheme.cards[0];
    if (!src || !dst) return;
    const nextEdge = {
      id: createSchemeElementId('edge'),
      mode: 'auto' as const,
      source: { kind: 'card' as const, cardId: src.id, trigger: 'completed' as const },
      target: { kind: 'card' as const, cardId: dst.id },
      enabled: true,
    };
    onChange({ ...scheme, edges: [...scheme.edges, nextEdge] });
    setSelected({ kind: 'edge', id: nextEdge.id });
  };

  const handleConnect = (conn: Connection) => {
    if (readOnly || !conn.source || !conn.target) return;
    if (!conn.source.startsWith('card:') || !conn.target.startsWith('card:')) return;
    const srcId = conn.source.slice('card:'.length);
    const dstId = conn.target.slice('card:'.length);
    if (srcId === dstId) return;
    const nextEdge = {
      id: createSchemeElementId('edge'),
      mode: 'auto' as const,
      source: { kind: 'card' as const, cardId: srcId, trigger: 'completed' as const },
      target: { kind: 'card' as const, cardId: dstId },
      enabled: true,
    };
    onChange({ ...scheme, edges: [...scheme.edges, nextEdge] });
    setSelected({ kind: 'edge', id: nextEdge.id });
  };

  const handleNodeDragStop: OnNodeDrag<Node> = (_event, node) => {
    if (readOnly) return;
    const pos = { x: Math.round(node.position.x), y: Math.round(node.position.y) };
    if (node.id.startsWith('area:')) {
      const areaId = node.id.slice('area:'.length);
      onChange({
        ...scheme,
        areas: scheme.areas.map((a) => (a.id === areaId ? { ...a, position: pos } : a)),
      });
    } else if (node.id.startsWith('card:')) {
      const cardId = node.id.slice('card:'.length);
      onChange({
        ...scheme,
        cards: scheme.cards.map((c) => (c.id === cardId ? { ...c, position: pos } : c)),
      });
    }
  };

  const handleNodeClick = (_event: React.MouseEvent, node: Node) => {
    if (node.id.startsWith('area:')) setSelected({ kind: 'area', id: node.id.slice(5) });
    else if (node.id.startsWith('card:')) setSelected({ kind: 'card', id: node.id.slice(5) });
    else setSelected(null);
  };

  const handleNodeDoubleClick = (_event: React.MouseEvent, node: Node) => {
    if (!node.id.startsWith('card:')) return;
    const card = scheme.cards.find((c) => c.id === node.id.slice(5));
    if (card) openCard({ kind: 'process-type', id: card.typeId });
  };

  const handleEdgeClick = (_event: React.MouseEvent, edge: Edge) => {
    if (edge.id.startsWith('edge:')) setSelected({ kind: 'edge', id: edge.id.slice(5) });
    else if (workflow?.transitions.some((t) => t.id === edge.id)) {
      setSelected({ kind: 'transition', id: edge.id });
    }
  };

  return (
    <ReactFlowProvider>
      <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
        <SchemeEditorToolbar
          leading={leading}
          readOnly={readOnly}
          canAddCard={activeTaskTypes.length > 0}
          canAddEdge={scheme.cards.length > 0}
          canSyncAreas={Boolean(folderTree && folderTree.length > 0)}
          errorProblems={errorProblems}
          showSaveButton={showSaveButton}
          dirty={dirty}
          saving={saving}
          onAddCard={handleAddCard}
          onAddEdge={handleAddEdge}
          onSyncAreas={() => onChange(syncAreasFromFolderTree(scheme, folderTree))}
          onSave={onSave}
        />
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <div className="relative min-w-0 flex-1">
            <FlowCanvas
              nodes={graph.nodes}
              edges={graph.edges}
              extraNodeTypes={EXTRA_NODE_TYPES}
              extraEdgeTypes={EXTRA_EDGE_TYPES}
              interactive={!readOnly}
              fitKey={fitKey}
              onConnect={handleConnect}
              onNodeDragStop={handleNodeDragStop}
              onNodeClick={handleNodeClick}
              onNodeDoubleClick={handleNodeDoubleClick}
              onEdgeClick={handleEdgeClick}
              onPaneClick={() => setSelected(null)}
            />
          </div>
          <SchemeInspectorHost
            selected={selected}
            scheme={scheme}
            workflow={workflow}
            folderTree={folderTree}
            processTypes={processTypes}
            roles={roles}
            readOnly={readOnly}
            completedCardIds={completedCardIds}
            firedCardIds={firedCardIds}
            firedEdgeIds={firedEdgeIds}
            onChange={onChange}
            onToggleCollapseArea={handleToggleCollapseArea}
            onOpenTaskType={(typeId) => openCard({ kind: 'process-type', id: typeId })}
            onClose={() => setSelected(null)}
          />
        </div>
      </div>
    </ReactFlowProvider>
  );
}
