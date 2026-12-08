import type { ReactNode } from 'react';
import {
  checkProjectScheme,
  ui,
  type CustomFieldDefinition,
  type FolderTreeNode,
  type NodeKind,
  type ProcessType,
  type ProjectSchemeArea,
  type ProjectSchemeCard,
  type ProjectSchemeDocument,
  type ProjectSchemeEdge,
  type ProjectSchemeProblem,
  type ProjectTypeRole,
  type SchemeTaskTypeFacts,
  type WorkflowDocument,
} from '@nodus/contracts';

/** Входные свойства единого редактора схемы проекта (`ProjectSchemeEditor`). */
export interface ProjectSchemeEditorProps {
  fitKey: string;
  projectTypeId?: string | null;
  workflow: WorkflowDocument | null;
  folderTree: readonly FolderTreeNode[] | null | undefined;
  scheme: ProjectSchemeDocument;
  nodeKinds: readonly NodeKind[];
  processTypes: readonly ProcessType[];
  roles: readonly ProjectTypeRole[];
  readOnly: boolean;
  canManageWorkflow?: boolean;
  dirty: boolean;
  saving?: boolean;
  currentStageId?: string | null;
  passedStageIds?: readonly string[];
  completedCardIds?: readonly string[];
  firedCardIds?: readonly string[];
  firedEdgeIds?: readonly string[];
  onChange: (next: ProjectSchemeDocument) => void;
  onSave?: () => void;
  onErrorCountChange?: (count: number) => void;
  showSaveButton?: boolean;
  leading?: ReactNode;
}

/** Генерирует короткий устойчивый идентификатор элемента схемы проекта (без спецсимволов). */
export function createSchemeElementId(prefix: 'area' | 'card' | 'edge'): string {
  const rand = crypto.randomUUID().replace(/-/g, '').slice(0, 10);
  return `${prefix}_${rand}`;
}

/**
 * Синхронизирует области схемы с деревом папок проекта:
 * добавляет отсутствующие узлы дерева (с аккуратной сеткой позиций под полосой статусов)
 * и сохраняет позиции и условия существующих областей.
 */
export function syncAreasFromFolderTree(
  scheme: ProjectSchemeDocument,
  folderTree: readonly FolderTreeNode[] | null | undefined,
  protectedAreaIds?: ReadonlySet<string>,
): ProjectSchemeDocument {
  if (!folderTree || folderTree.length === 0) return scheme;
  const existingByTreeId = new Map(scheme.areas.map((a) => [a.treeNodeId, a] as const));
  const nextAreas: ProjectSchemeArea[] = [];
  const includedIds = new Set<string>();
  let addedIndex = 0;

  for (const node of folderTree) {
    const existing = existingByTreeId.get(node.id);
    if (existing) {
      nextAreas.push(existing);
      includedIds.add(existing.id);
      continue;
    }
    const col = (scheme.areas.length + addedIndex) % 3;
    const row = Math.floor((scheme.areas.length + addedIndex) / 3);
    // Используем сам `node.id` (≤ 64 символов, совместимо со схемой и посевом).
    const areaId = node.id.slice(0, 64);
    nextAreas.push({
      id: areaId,
      treeNodeId: node.id,
      condition: null,
      collapsed: false,
      position: { x: 40 + col * 310, y: 200 + row * 240 },
      width: 280,
      height: 200,
    });
    includedIds.add(areaId);
    addedIndex += 1;
  }

  // Сохраняем защищённые области (например, содержащие уже сработавшие карточки идущего проекта).
  if (protectedAreaIds && protectedAreaIds.size > 0) {
    for (const area of scheme.areas) {
      if (protectedAreaIds.has(area.id) && !includedIds.has(area.id)) {
        nextAreas.push(area);
      }
    }
  }

  return { ...scheme, areas: nextAreas };
}

/** Создаёт новую карточку работы по умолчанию для выбранного типа задачи и области. */
export function defaultCardForType(params: {
  areaId: string | null;
  taskType: ProcessType;
  existingCount: number;
}): ProjectSchemeCard {
  return {
    id: createSchemeElementId('card'),
    areaId: params.areaId,
    typeId: params.taskType.id,
    name: params.taskType.name,
    title: { kind: 'literal', value: params.taskType.name },
    description: null,
    fields: [],
    deadline: { kind: 'none' },
    assignee: { kind: 'project_role', role: 'manager' },
    createdBy: 'scheme',
    quantity: { kind: 'single' },
    place: 'area_folder',
    joinMode: 'all',
    condition: null,
    enabled: true,
    portsCollapsed: true,
    position: params.areaId
      ? { x: 20, y: 64 + (params.existingCount % 4) * 108 }
      : { x: 40 + (params.existingCount % 3) * 270, y: 180 },
  };
}

/** Читаемая подпись исполнителя карточки работы для узла холста. */
export function schemeAssigneeLabel(
  card: ProjectSchemeCard,
  roles: readonly ProjectTypeRole[],
): string {
  const rs = ui.projectScheme.roles;
  const ss = ui.projectScheme.scheme;
  const assignee = card.assignee;
  if (assignee.kind === 'ask') return ss.assigneeAsk;
  if (assignee.kind === 'project_role') {
    const map = {
      manager: rs.builtinManager,
      assistant: rs.builtinAssistant,
      participant: rs.builtinParticipant,
      observer: rs.builtinObserver,
    };
    return map[assignee.role];
  }
  const role = roles.find((r) => r.fieldId === assignee.fieldId);
  return role?.name ?? ss.assigneeTypeRole;
}

/** Читаемая подпись срока карточки работы (`null`, если без срока). */
export function schemeDeadlineLabel(card: ProjectSchemeCard): string | null {
  const ss = ui.projectScheme.scheme;
  if (card.deadline.kind === 'none') return null;
  if (card.deadline.kind === 'ask') return ss.deadlineAsk;
  return ss.deadlineWorkdaysShort.replace('{days}', String(card.deadline.days));
}

/** Короткая подпись связи на холсте схемы проекта. */
export function schemeEdgeLabel(
  edge: ProjectSchemeEdge,
  workflow: WorkflowDocument | null,
): string {
  const ss = ui.projectScheme.scheme;
  const src = edge.source;
  if (src.kind === 'card') return ss.triggers[src.trigger];
  if (src.kind === 'project_stage') {
    const st = workflow?.stages.find((s) => s.id === src.stageId);
    return st ? st.name : ss.edgeSourceProjectStage;
  }
  if (src.kind === 'project_transition') {
    const tr = workflow?.transitions.find((t) => t.id === src.transitionId);
    return tr ? tr.name : ss.edgeSourceProjectTransition;
  }
  if (src.kind === 'project_action') {
    const act = workflow?.actions?.find((a) => a.id === src.actionId);
    return act ? act.name : ss.edgeSourceProjectAction;
  }
  return ss.edgeSourceFolderAction;
}

/** Собирает id областей, содержащих уже сработавшие карточки идущего проекта. */
export function collectProtectedAreaIds(
  scheme: ProjectSchemeDocument,
  firedCardIds: readonly string[],
): Set<string> {
  const firedSet = new Set(firedCardIds);
  const out = new Set<string>();
  for (const c of scheme.cards) {
    if (c.areaId && firedSet.has(c.id)) out.add(c.areaId);
  }
  return out;
}

/** Создаёт новую авто-связь между карточками либо от карточки к первой вехе-переходу. */
export function buildDefaultSchemeEdge(
  scheme: ProjectSchemeDocument,
  workflow: WorkflowDocument | null,
): ProjectSchemeEdge | null {
  const src = scheme.cards[0];
  if (!src) return null;
  const secondCard = scheme.cards[1];
  const firstTransition = workflow?.transitions[0];
  if (!secondCard && !firstTransition) return null;
  return {
    id: createSchemeElementId('edge'),
    mode: 'auto',
    source: { kind: 'card', cardId: src.id, trigger: 'completed' },
    target: secondCard
      ? { kind: 'card', cardId: secondCard.id }
      : { kind: 'project_transition', transitionId: firstTransition!.id },
    enabled: true,
  };
}

/** Возвращает черновик схемы с локально переопределённой свёрнутостью областей (для `readOnly`). */
export function applyLocalCollapsedAreas(
  scheme: ProjectSchemeDocument,
  readOnly: boolean,
  localCollapsed: Readonly<Record<string, boolean>>,
): ProjectSchemeDocument {
  if (!readOnly || Object.keys(localCollapsed).length === 0) return scheme;
  return {
    ...scheme,
    areas: scheme.areas.map((a) =>
      localCollapsed[a.id] !== undefined ? { ...a, collapsed: localCollapsed[a.id]! } : a,
    ),
  };
}

/** Применяет новые координаты перетащенного узла холста (`area:` или `card:`) к схеме. */
export function applySchemeNodePosition(
  scheme: ProjectSchemeDocument,
  nodeId: string,
  pos: { x: number; y: number },
): ProjectSchemeDocument | null {
  if (nodeId.startsWith('area:')) {
    const areaId = nodeId.slice(5);
    return {
      ...scheme,
      areas: scheme.areas.map((a) => (a.id === areaId ? { ...a, position: pos } : a)),
    };
  }
  if (nodeId.startsWith('card:')) {
    const cardId = nodeId.slice(5);
    return {
      ...scheme,
      cards: scheme.cards.map((c) => (c.id === cardId ? { ...c, position: pos } : c)),
    };
  }
  return null;
}

/** Создаёт авто-связь между двумя карточками при перетягивании ребра на холсте. */
export function buildConnectedCardEdge(
  sourceNodeId: string | null,
  targetNodeId: string | null,
): ProjectSchemeEdge | null {
  if (!sourceNodeId?.startsWith('card:') || !targetNodeId?.startsWith('card:')) return null;
  const srcId = sourceNodeId.slice(5);
  const dstId = targetNodeId.slice(5);
  if (srcId === dstId) return null;
  return {
    id: createSchemeElementId('edge'),
    mode: 'auto',
    source: { kind: 'card', cardId: srcId, trigger: 'completed' },
    target: { kind: 'card', cardId: dstId },
    enabled: true,
  };
}

/** Выполняет клиентскую проверку черновика схемы проекта через единый `checkProjectScheme`. */
export function validateSchemeDraft(params: {
  scheme: ProjectSchemeDocument;
  workflow: WorkflowDocument | null;
  folderTree: readonly FolderTreeNode[] | null | undefined;
  roles: readonly ProjectTypeRole[];
  nodeKinds: readonly NodeKind[];
  taskTypeFacts: ReadonlyMap<string, SchemeTaskTypeFacts>;
  fieldDefs: readonly CustomFieldDefinition[];
  loading: boolean;
}): ProjectSchemeProblem[] {
  if (!params.workflow || params.loading) return [];
  const folderActions = new Map(
    params.nodeKinds.map((k) => [k.id, new Set((k.actions ?? []).map((a) => a.id))] as const),
  );
  return checkProjectScheme(params.scheme, {
    folderTree: params.folderTree ?? null,
    roles: params.roles,
    projectStages: params.workflow.stages.map((st) => ({ id: st.id, isInitial: st.isInitial })),
    projectTransitions: params.workflow.transitions.map(({ id, fromStageId, toStageId }) => ({
      id,
      fromStageId,
      toStageId,
    })),
    projectActionIds: new Set((params.workflow.actions ?? []).map((a) => a.id)),
    folderActionIdsByKind: folderActions,
    taskTypes: params.taskTypeFacts,
    activeFieldIds: new Set(params.fieldDefs.map((d) => d.id)),
    activeFieldNumbers: new Set(params.fieldDefs.map((d) => d.number)),
  });
}

/** Определяет выбор элемента инспектора по id узла или ребра React Flow. */
export function resolveSchemeNodeSelection(
  nodeId: string,
): { kind: 'area' | 'card'; id: string } | null {
  if (nodeId.startsWith('area:')) return { kind: 'area', id: nodeId.slice(5) };
  if (nodeId.startsWith('card:')) return { kind: 'card', id: nodeId.slice(5) };
  return null;
}

/** Определяет выбор связи или вехи инспектора по id ребра React Flow. */
export function resolveSchemeEdgeSelection(
  edgeId: string,
  workflow: WorkflowDocument | null,
): { kind: 'edge' | 'transition'; id: string } | null {
  if (edgeId.startsWith('edge:')) return { kind: 'edge', id: edgeId.slice(5) };
  if (workflow?.transitions.some((t) => t.id === edgeId)) return { kind: 'transition', id: edgeId };
  return null;
}
