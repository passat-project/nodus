import type {
  FolderTreeNode,
  ProcessType,
  ProjectSchemeArea,
  ProjectSchemeCard,
  ProjectSchemeDocument,
  ProjectSchemeEdge,
  ProjectTypeRole,
  WorkflowDocument,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';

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
): ProjectSchemeDocument {
  if (!folderTree || folderTree.length === 0) return scheme;
  const existingByTreeId = new Map(scheme.areas.map((a) => [a.treeNodeId, a] as const));
  const nextAreas: ProjectSchemeArea[] = [];
  let addedIndex = 0;

  for (const node of folderTree) {
    const existing = existingByTreeId.get(node.id);
    if (existing) {
      nextAreas.push(existing);
      continue;
    }
    const col = (scheme.areas.length + addedIndex) % 3;
    const row = Math.floor((scheme.areas.length + addedIndex) / 3);
    nextAreas.push({
      id: `area_${node.id}`,
      treeNodeId: node.id,
      condition: null,
      collapsed: false,
      position: { x: 40 + col * 310, y: 200 + row * 240 },
      width: 280,
      height: 200,
    });
    addedIndex += 1;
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
  return `+${card.deadline.days} дн.`;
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
