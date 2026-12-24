import {
  checkFolderTree,
  ErrorCode,
  Permission,
  type AuthUser,
  type FolderTreeNode,
  type ProjectSchemeDocument,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import type { NodeKindsRepository } from '../project-node-kinds.repository.js';
import { isTreeNodeCompatibleWithFields } from '../project-composition-plan.helpers.js';

/**
 * Объединяет сработавшие `edgeId` из `workflow_rule_runs` (auto, `joinMode: 'all'`, авто-вехи)
 * и `record_origins` (`by_button`, #38). Составные ключи `card:<id>` и `milestone:<transitionId>`
 * разворачиваются во все входящие связи соответствующей карточки/перехода.
 */
export function mergeFiredEdgeIds(
  fromRuleRuns: readonly string[],
  projectTasks: readonly { originStepId?: string | null }[],
  scheme?: Pick<ProjectSchemeDocument, 'edges'>,
): string[] {
  const set = new Set<string>();
  for (const raw of fromRuleRuns) {
    if (raw.startsWith('card:')) {
      const cardId = raw.slice('card:'.length);
      for (const edge of scheme?.edges ?? []) {
        if (edge.target.kind === 'card' && edge.target.cardId === cardId) set.add(edge.id);
      }
      continue;
    }
    if (raw.startsWith('milestone:')) {
      const transitionId = raw.slice('milestone:'.length);
      for (const edge of scheme?.edges ?? []) {
        if (
          edge.target.kind === 'project_transition' &&
          edge.target.transitionId === transitionId
        ) {
          set.add(edge.id);
        }
      }
      continue;
    }
    set.add(raw);
  }
  for (const task of projectTasks) {
    if (task.originStepId?.startsWith('edge:')) set.add(task.originStepId.slice('edge:'.length));
  }
  return [...set];
}

/**
 * Проверяет дерево папок идущего проекта на валидность видов/полей-списков
 * и неизменяемость (`id`, `kindId`, `parentId`, совместимость `presetFields`/`allowedOptionIds`)
 * узлов, по которым уже созданы папки проекта (#468, #38 п.15).
 */
export async function validateInstanceFolderTreeOrThrow(
  deps: { customFields: CustomFieldRegistry; nodeKinds: NodeKindsRepository },
  projectId: string,
  folderTree: readonly FolderTreeNode[],
  existingNodes: readonly {
    treeNodeId?: string | null;
    kindId: string;
    customFields?: unknown;
  }[],
  tx?: TransactionClient,
  previousFolderTree?: readonly FolderTreeNode[] | null,
): Promise<void> {
  const nextById = new Map(folderTree.map((n) => [n.id, n] as const));
  const prevById = new Map((previousFolderTree ?? []).map((n) => [n.id, n] as const));
  for (const node of existingNodes) {
    if (!node.treeNodeId) continue;
    const next = nextById.get(node.treeNodeId);
    if (!next || next.kindId !== node.kindId) {
      throw new DomainException(
        ErrorCode.PROJECT_SCHEME_PASSED_LOCKED,
        'Folder tree node with existing project folders cannot be removed or change kindId',
        { projectId, treeNodeId: node.treeNodeId },
        409,
      );
    }
    const prev = prevById.get(node.treeNodeId);
    if (prev && (next.parentId ?? null) !== (prev.parentId ?? null)) {
      throw new DomainException(
        ErrorCode.PROJECT_SCHEME_PASSED_LOCKED,
        'Folder tree node with existing project folders cannot change parentId',
        { projectId, treeNodeId: node.treeNodeId },
        409,
      );
    }
    if (
      node.customFields !== undefined &&
      !isTreeNodeCompatibleWithFields(next, node.customFields)
    ) {
      throw new DomainException(
        ErrorCode.PROJECT_SCHEME_PASSED_LOCKED,
        'Folder tree node presets or allowed options conflict with existing project folders',
        { projectId, treeNodeId: node.treeNodeId },
        409,
      );
    }
  }
  const [kinds, defs] = await Promise.all([
    deps.nodeKinds.list(tx),
    deps.customFields.definitions({}, tx),
  ]);
  const listFieldIds = new Set(defs.filter((d) => d.type === 'enum').map((d) => d.id));
  const treeProblems = checkFolderTree(folderTree, {
    knownKindIds: new Set(kinds.map((k) => k.id)),
    activeKindIds: new Set(kinds.filter((k) => !k.archivedAt).map((k) => k.id)),
    listFieldIds,
  });
  if (treeProblems.length > 0) {
    throw new DomainException(
      ErrorCode.PROJECT_FOLDER_TREE_INVALID,
      'Project folder tree is invalid',
      { projectId, problems: treeProblems },
    );
  }
}

/** Право редактировать схему: только `project.setup.manage` или руководитель неархивного проекта. */
export function canUserEditProjectScheme(
  user: AuthUser,
  project: { managerId: string; archivedAt: Date | null },
): boolean {
  return (
    project.archivedAt === null &&
    (user.permissions.includes(Permission.PROJECT_SETUP_MANAGE) || project.managerId === user.id)
  );
}

/** Проверяет видимость секретного проекта под транзакцией `FOR UPDATE` (без оракула — 404). */
export async function assertLockedProjectVisible(
  user: AuthUser,
  project: { id: string; visibility: string; managerId: string },
  participants: {
    rowsOfProject: (projectId: string, tx?: TransactionClient) => Promise<{ userId: string }[]>;
  },
  tx: TransactionClient,
): Promise<void> {
  if (
    project.visibility === 'secret' &&
    !user.permissions.includes(Permission.PROJECT_VIEW_SECRET) &&
    project.managerId !== user.id &&
    !(await participants.rowsOfProject(project.id, tx)).some((r) => r.userId === user.id)
  ) {
    throw DomainException.notFound('Project not found');
  }
}

/** Проверяет, что проект не в архиве и пользователь имеет право править его схему. */
export function assertProjectSchemeEditable(
  user: AuthUser,
  project: { id: string; managerId: string; archivedAt: Date | null },
): void {
  if (project.archivedAt !== null) {
    throw new DomainException(
      ErrorCode.PROJECT_ARCHIVED,
      'Archived project scheme cannot be edited',
      { projectId: project.id },
    );
  }
  if (!canUserEditProjectScheme(user, project)) {
    throw DomainException.forbidden(
      'Only project manager or project setup administrator can edit project scheme',
    );
  }
}

/** Каноническая сериализация без визуальной геометрии (`position`/`collapsed`) для сравнения логики вех/карточек. */
export function schemeContentSnapshot(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(schemeContentSnapshot).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([k, v]) => k !== 'position' && k !== 'collapsed' && v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${schemeContentSnapshot(v)}`).join(',')}}`;
}

/** Вычисляет обратное транзитивное замыкание карточки (предки, инцидентные рёбра и области) для проверки доступа. */
export function schemeCardContextSnapshot(
  scheme: ProjectSchemeDocument | undefined,
  card: ProjectSchemeDocument['cards'][number],
): string {
  if (!scheme) return '';
  const cardsById = new Map(scheme.cards.map((c) => [c.id, c] as const));
  const areasById = new Map(scheme.areas.map((a) => [a.id, a] as const));
  const edgeIds = new Set<string>();
  const ancestorIds = new Set<string>();
  const visited = new Set<string>([card.id]);
  const queue = [card.id];
  for (const e of scheme.edges) {
    if (e.source.kind === 'card' && e.source.cardId === card.id) edgeIds.add(e.id);
  }
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const e of scheme.edges) {
      if (e.target.kind !== 'card' || e.target.cardId !== cur) continue;
      edgeIds.add(e.id);
      if (e.source.kind === 'card' && !visited.has(e.source.cardId)) {
        visited.add(e.source.cardId);
        ancestorIds.add(e.source.cardId);
        queue.push(e.source.cardId);
      }
    }
  }
  const edges = scheme.edges
    .filter((e) => edgeIds.has(e.id))
    .sort((a, b) => a.id.localeCompare(b.id));
  const ancestors = [...ancestorIds]
    .sort()
    .map((id) => cardsById.get(id))
    .filter(Boolean);
  const areas = [
    ...new Set([card, ...(ancestors as typeof scheme.cards)].map((c) => c.areaId).filter(Boolean)),
  ]
    .sort()
    .map((id) => areasById.get(id!))
    .filter(Boolean)
    .map((a) => ({ id: a!.id, treeNodeId: a!.treeNodeId, condition: a!.condition ?? null }));
  return schemeContentSnapshot({ card: { ...card, enabled: true }, ancestors, edges, areas });
}

/**
 * Без `workflow.manage` запрещает:
 * 1. Включать `autoApply: true` на переходе с ограничениями доступа, валидаторами, `press` или шагами.
 * 2. Менять обратное замыкание входящих связей, исходных карточек и их областей у существующей авто-вехи (#38 security).
 */
export function assertNoRestrictedAutoMilestonesAdded(params: {
  user: { id: string; permissions: readonly string[] };
  previousScheme: ProjectSchemeDocument;
  nextScheme: ProjectSchemeDocument;
  transitions: readonly {
    id: string;
    toStageId?: string;
    press?: unknown;
    rules: {
      conditions: readonly unknown[];
      validators: readonly unknown[];
      steps: readonly unknown[];
    };
  }[];
  /** Стадии маршрута (переходы в `closed` или `resultIssued` всегда защищены без `workflow.manage`). */
  stages?: readonly { id: string; systemState?: string; resultIssued?: boolean }[];
  /** Может ли актёр сам выполнять открытые переходы без условий (для идущего проекта — РП или `project.manage`). */
  canExecuteOpenTransitions?: boolean;
}): void {
  if (params.user.permissions.includes(Permission.WORKFLOW_MANAGE)) return;
  const protectedStageIds = new Set(
    (params.stages ?? [])
      .filter((s) => s.systemState === 'closed' || Boolean(s.resultIssued))
      .map((s) => s.id),
  );
  const prevAuto = new Set(
    params.previousScheme.milestones.filter((m) => m.autoApply).map((m) => m.transitionId),
  );
  // Собираем всё обратное замыкание графа вехи (рёбра, транзитивные карточки и их области с condition/treeNodeId).
  const incomingSignature = (scheme: ProjectSchemeDocument, transitionId: string): string => {
    const cardById = new Map(scheme.cards.map((c) => [c.id, c] as const));
    const areaById = new Map(scheme.areas.map((a) => [a.id, a] as const));
    const visitedEdgeIds = new Set<string>();
    const visitedCardIds = new Set<string>();
    const cardQueue: string[] = [];

    for (const edge of scheme.edges) {
      if (edge.target.kind === 'project_transition' && edge.target.transitionId === transitionId) {
        visitedEdgeIds.add(edge.id);
        if (edge.source.kind === 'card' && !visitedCardIds.has(edge.source.cardId)) {
          visitedCardIds.add(edge.source.cardId);
          cardQueue.push(edge.source.cardId);
        }
      }
    }
    while (cardQueue.length > 0) {
      const cardId = cardQueue.shift()!;
      for (const edge of scheme.edges) {
        if (edge.target.kind !== 'card' || edge.target.cardId !== cardId) continue;
        visitedEdgeIds.add(edge.id);
        if (edge.source.kind === 'card' && !visitedCardIds.has(edge.source.cardId)) {
          visitedCardIds.add(edge.source.cardId);
          cardQueue.push(edge.source.cardId);
        }
      }
    }

    const edges = scheme.edges
      .filter((e) => visitedEdgeIds.has(e.id))
      .sort((a, b) => a.id.localeCompare(b.id));
    const cards = [...visitedCardIds]
      .sort()
      .map((id) => cardById.get(id))
      .filter((c): c is NonNullable<typeof c> => Boolean(c));
    const areaIds = [
      ...new Set(cards.map((c) => c.areaId).filter((id): id is string => Boolean(id))),
    ].sort();
    const areas = areaIds
      .map((id) => areaById.get(id))
      .filter((a): a is NonNullable<typeof a> => Boolean(a));
    return schemeContentSnapshot({ edges, cards, areas });
  };
  for (const m of params.nextScheme.milestones) {
    if (!m.autoApply) continue;
    const tr = params.transitions.find((t) => t.id === m.transitionId);
    const leadsToProtectedStage = Boolean(tr?.toStageId && protectedStageIds.has(tr.toStageId));
    const restricted =
      params.canExecuteOpenTransitions === false ||
      leadsToProtectedStage ||
      Boolean(
        tr &&
        (Boolean(tr.press) ||
          tr.rules.conditions.length > 0 ||
          tr.rules.validators.length > 0 ||
          tr.rules.steps.length > 0),
      );
    if (!restricted) continue;
    if (!prevAuto.has(m.transitionId)) {
      throw DomainException.forbidden(
        'Cannot enable automatic milestone on a restricted or step-bearing transition without workflow.manage',
      );
    }
    if (
      incomingSignature(params.previousScheme, m.transitionId) !==
      incomingSignature(params.nextScheme, m.transitionId)
    ) {
      throw DomainException.forbidden(
        'Cannot modify incoming edges or source cards of a restricted automatic milestone without workflow.manage',
      );
    }
  }
}
