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

import { createSchemeElementId } from './scheme-connect-helpers.js';

export {
  applyLocalCollapsedAreas,
  applySchemeNodePosition,
  buildConnectedCardEdge,
  buildConnectedSchemeEdge,
  buildDefaultSchemeEdge,
  createSchemeElementId,
  patchSchemeEdgeLayout,
  reconnectSchemeEdge,
  resolveSchemeEdgeSelection,
  resolveSchemeNodeSelection,
} from './scheme-connect-helpers.js';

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
