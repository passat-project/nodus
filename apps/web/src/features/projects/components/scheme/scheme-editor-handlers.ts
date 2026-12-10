import type { Connection, Edge, Node, XYPosition } from '@xyflow/react';
import {
  PROJECT_SCHEME_LIMITS,
  ui,
  type ProcessType,
  type ProjectSchemeDocument,
  type WorkflowDocument,
} from '@nodus/contracts';
import { toast } from 'sonner';

import { deleteSchemeAreas, findFreeRootCardPosition } from './scheme-area-geometry.js';
import { buildConnectedSchemeEdge, reconnectSchemeEdge } from './scheme-connect-helpers.js';
import { defaultCardForType } from './scheme-graph-builder.js';
import type { SchemeSelection } from './scheme-inspector-area.js';

/** Удаляет выделенные области, карточки и связи автономного редактора схемы с учётом защищённых. */
export function applySchemeElementsDelete(params: {
  scheme: ProjectSchemeDocument;
  removedNodes: readonly Node[];
  removedEdges: readonly Edge[];
  protectedAreaIds: ReadonlySet<string>;
  firedCardIds: readonly string[];
  firedEdgeIds: readonly string[];
}): ProjectSchemeDocument | null {
  const { scheme, removedNodes, removedEdges, protectedAreaIds, firedCardIds, firedEdgeIds } =
    params;
  const firedEdgeSet = new Set(firedEdgeIds);
  const rmAreas = new Set(
    removedNodes.filter((n) => n.id.startsWith('area:')).map((n) => n.id.slice(5)),
  );
  // Защищаем от удаления карточки, уже создавшие задачи или инцидентные сработавшим связям.
  const rmCards = new Set(
    removedNodes
      .filter((n) => {
        if (!n.id.startsWith('card:')) return false;
        const cardId = n.id.slice(5);
        if (firedCardIds.includes(cardId)) return false;
        const hasFiredEdge = scheme.edges.some(
          (e) =>
            firedEdgeSet.has(e.id) &&
            ((e.source.kind === 'card' && e.source.cardId === cardId) ||
              (e.target.kind === 'card' && e.target.cardId === cardId)),
        );
        return !hasFiredEdge;
      })
      .map((n) => n.id.slice(5)),
  );
  const rmEdges = new Set(
    removedEdges
      .filter((e) => e.id.startsWith('edge:') && !firedEdgeSet.has(e.id.slice(5)))
      .map((e) => e.id.slice(5)),
  );
  if (rmAreas.size === 0 && rmCards.size === 0 && rmEdges.size === 0) return null;
  const afterAreas =
    rmAreas.size > 0 ? deleteSchemeAreas(scheme, rmAreas, protectedAreaIds) : scheme;
  return {
    ...afterAreas,
    cards: afterAreas.cards.filter((c) => !rmCards.has(c.id)),
    edges: afterAreas.edges.filter(
      (e) =>
        !rmEdges.has(e.id) &&
        !(e.source.kind === 'card' && rmCards.has(e.source.cardId)) &&
        !(e.target.kind === 'card' && rmCards.has(e.target.cardId)),
    ),
  };
}

/** Определяет, нужно ли сбрасывать `editingAreaId` при клике по выбранному элементу. */
export function shouldExitAreaEditing(
  scheme: ProjectSchemeDocument,
  editingAreaId: string | null,
  next: SchemeSelection,
): boolean {
  if (!editingAreaId) return false;
  if (!next) return true;
  if (next.kind === 'area' && next.id === editingAreaId) return false;
  if (next.kind === 'card') {
    return scheme.cards.find((c) => c.id === next.id)?.areaId !== editingAreaId;
  }
  return true;
}

/** Обрабатывает двойной клик по узлу схемы: вход в правку области или открытие типа задачи. */
export function resolveSchemeDoubleClick(params: {
  nodeId: string;
  scheme: ProjectSchemeDocument;
  editingAreaId: string | null;
  readOnly: boolean;
  canManageWorkflow: boolean;
}):
  | { kind: 'toggle_area'; areaId: string | null }
  | { kind: 'open_task_type'; typeId: string }
  | null {
  const { nodeId, scheme, editingAreaId, readOnly, canManageWorkflow } = params;
  if (nodeId.startsWith('area:') && !readOnly) {
    const areaId = nodeId.slice(5);
    const area = scheme.areas.find((a) => a.id === areaId);
    if (!area || area.collapsed) return null;
    return { kind: 'toggle_area', areaId: editingAreaId === areaId ? null : areaId };
  }
  if (!nodeId.startsWith('card:')) return null;
  const card = scheme.cards.find((c) => c.id === nodeId.slice(5));
  if (!card) return null;
  if (card.areaId && editingAreaId !== card.areaId && !readOnly) {
    return { kind: 'toggle_area', areaId: card.areaId };
  }
  return canManageWorkflow ? { kind: 'open_task_type', typeId: card.typeId } : null;
}

/** Применяет локальную позицию перетаскивания к узлам слоя схемы проекта. */
export function applySchemeDragNodes(
  nodes: readonly Node[],
  drag: { id: string; position: XYPosition } | null,
): readonly Node[] {
  if (!drag) return nodes;
  return nodes.map((n) => (n.id === drag.id ? { ...n, position: drag.position } : n));
}

/** Переключает флаг автоперехода вехи для выбранного перехода маршрута проекта. */
export function toggleSchemeMilestoneAuto(
  prev: ProjectSchemeDocument,
  transitionId: string,
  autoApply: boolean,
): ProjectSchemeDocument {
  const rest = prev.milestones.filter((m) => m.transitionId !== transitionId);
  return { ...prev, milestones: autoApply ? [...rest, { transitionId, autoApply: true }] : rest };
}

/** Проверяет, доступно ли добавление новой связи в схеме (карточки/переходы и лимит). */
export function canAddSchemeEdge(
  draft: ProjectSchemeDocument,
  workflow: WorkflowDocument | null,
): boolean {
  return (
    draft.edges.length < PROJECT_SCHEME_LIMITS.edges &&
    (draft.cards.length >= 2 ||
      (draft.cards.length === 1 && (workflow?.transitions.length ?? 0) > 0))
  );
}

/**
 * Создаёт новую карточку работы по первому активному типу задачи (#1377):
 * если явно выделена область или активен режим её правки — добавляет внутрь неё;
 * иначе создаёт карточку вне папок (`areaId: null`) на свободном месте холста.
 */
export function createNextSchemeCard(
  draft: ProjectSchemeDocument,
  activeTaskTypes: readonly ProcessType[],
  selected: SchemeSelection,
  editingAreaId?: string | null,
) {
  if (draft.cards.length >= PROJECT_SCHEME_LIMITS.cards || !activeTaskTypes[0]) return null;
  const areaId =
    selected?.kind === 'area'
      ? selected.id
      : editingAreaId && draft.areas.some((a) => a.id === editingAreaId)
        ? editingAreaId
        : null;
  const card = defaultCardForType({
    areaId,
    taskType: activeTaskTypes[0],
    existingCount: draft.cards.filter((c) => c.areaId === areaId).length,
  });
  return areaId === null ? { ...card, position: findFreeRootCardPosition(draft) } : card;
}

/** Обрабатывает новое соединение `onConnect` в автономном редакторе схемы проекта. */
export function runSchemeEditorConnect(params: {
  scheme: ProjectSchemeDocument;
  conn: Connection;
  workflow: WorkflowDocument | null;
  readOnly: boolean;
  onChange: (next: ProjectSchemeDocument) => void;
  setSelected: (sel: SchemeSelection) => void;
}): void {
  const { scheme, conn, workflow, readOnly, onChange, setSelected } = params;
  if (readOnly || scheme.edges.length >= PROJECT_SCHEME_LIMITS.edges) return;
  const res = buildConnectedSchemeEdge(
    conn.source,
    conn.target,
    workflow,
    conn.sourceHandle,
    conn.targetHandle,
  );
  if (!res) return;
  if ('reason' in res) {
    toast.info(ui.projectScheme.scheme.milestoneNoIncomingTransition);
    return;
  }
  onChange({ ...scheme, edges: [...scheme.edges, res.edge] });
  setSelected({ kind: 'edge', id: res.edge.id });
}

/** Обрабатывает переподключение конца связи `onReconnect` в автономном редакторе схемы. */
export function runSchemeEditorReconnect(params: {
  scheme: ProjectSchemeDocument;
  edge: Edge;
  conn: Connection;
  workflow: WorkflowDocument | null;
  readOnly: boolean;
  onChange: (next: ProjectSchemeDocument) => void;
  setSelected: (sel: SchemeSelection) => void;
}): void {
  const { scheme, edge, conn, workflow, readOnly, onChange, setSelected } = params;
  if (readOnly || !edge.id.startsWith('edge:')) return;
  const edgeId = edge.id.slice(5);
  const res = reconnectSchemeEdge({
    scheme,
    edgeId,
    source: conn.source,
    target: conn.target,
    sourceHandle: conn.sourceHandle,
    targetHandle: conn.targetHandle,
    workflow,
  });
  if (!res) return;
  if ('reason' in res) {
    toast.info(ui.projectScheme.scheme.milestoneNoIncomingTransition);
    return;
  }
  onChange(res.scheme);
  setSelected({ kind: 'edge', id: edgeId });
}

/** Создаёт новую карточку или связь по клику в тулбаре редактора схемы. */
export function runSchemeToolbarAdd(params: {
  kind: 'card' | 'edge';
  scheme: ProjectSchemeDocument;
  workflow: WorkflowDocument | null;
  activeTaskTypes: readonly ProcessType[];
  selected: SchemeSelection;
  editingAreaId?: string | null;
  readOnly: boolean;
  buildDefaultEdge: (
    s: ProjectSchemeDocument,
    wf: WorkflowDocument | null,
  ) => ProjectSchemeDocument['edges'][number] | null;
  onChange: (next: ProjectSchemeDocument) => void;
  setSelected: (sel: SchemeSelection) => void;
  setEditingAreaId?: (areaId: string | null) => void;
}): void {
  const {
    kind,
    scheme,
    workflow,
    activeTaskTypes,
    selected,
    editingAreaId,
    readOnly,
    buildDefaultEdge,
    onChange,
    setSelected,
    setEditingAreaId,
  } = params;
  if (readOnly) return;
  if (kind === 'card') {
    const nextCard = createNextSchemeCard(scheme, activeTaskTypes, selected, editingAreaId);
    if (!nextCard) return;
    onChange({ ...scheme, cards: [...scheme.cards, nextCard] });
    if (nextCard.areaId) setEditingAreaId?.(nextCard.areaId);
    setSelected({ kind: 'card', id: nextCard.id });
    return;
  }
  const nextEdge = buildDefaultEdge(scheme, workflow);
  if (!nextEdge) return;
  onChange({ ...scheme, edges: [...scheme.edges, nextEdge] });
  setSelected({ kind: 'edge', id: nextEdge.id });
}
