import type { FolderTreeNode } from './folder-tree.schemas.js';
import type { ProjectTypeRole } from './project-roles.schemas.js';
import type { ProjectSchemeCard, ProjectSchemeDocument } from './project-scheme.schemas.js';
import { checkAutoCycles, checkSchemeEdge } from './project-scheme-edge-check.js';

/**
 * Единая чистая проверка схемы проекта (#38 п.18, общая грамматика фронта и бэка).
 *
 * Возвращает список проблем с уровнем серьёзности (`error` блокирует сохранение,
 * `warning` показывается пользователю).
 */

/** Код проблемы валидации схемы проекта. */
export type ProjectSchemeProblemCode =
  | 'unreachable_project_stage'
  | 'missing_area'
  | 'missing_card'
  | 'missing_transition'
  | 'missing_source_stage'
  | 'missing_source_button'
  | 'task_type_not_allowed'
  | 'task_type_not_bound_to_folder'
  | 'missing_role'
  | 'missing_field'
  | 'missing_option'
  | 'auto_edge_cycle'
  | 'ask_assignee_only_auto'
  | 'invalid_edge_mode';

/** Одна проблема валидации схемы проекта. */
export interface ProjectSchemeProblem {
  code: ProjectSchemeProblemCode;
  severity: 'error' | 'warning';
  elementKind: 'stage' | 'area' | 'card' | 'edge' | 'milestone';
  elementId: string;
}

/** Сведения о маршруте типа задачи для проверки связей от статусов и кнопок. */
export interface SchemeTaskTypeFacts {
  id: string;
  /** Разрешён ли тип задачи в этом типе проекта (#665). */
  allowedInProjectType: boolean;
  /** Привязан ли к конкретному типу папки (`null` — доступен в любой папке). */
  folderKindId: string | null;
  /** Живые статусы маршрута этого типа задачи. */
  stageIds: ReadonlySet<string>;
  /** Живые кнопки-переходы маршрута этого типа задачи. */
  transitionIds: ReadonlySet<string>;
  /** Живые действия без смены статуса этого типа задачи. */
  actionIds: ReadonlySet<string>;
}

/** Факты внешней среды для валидации схемы проекта. */
export interface ProjectSchemeValidationFacts {
  /** Дерево папок типа проекта (или копия проекта). */
  folderTree: readonly FolderTreeNode[] | null;
  /** Роли типа проекта. */
  roles: readonly ProjectTypeRole[];
  /** Живые стадии маршрута проекта (для проверки достижимости). */
  projectStages: readonly { id: string; isInitial: boolean }[];
  /** Живые переходы маршрута проекта. */
  projectTransitions: readonly { id: string; fromStageId: string | null; toStageId: string }[];
  /** Живые действия проекта без смены статуса. */
  projectActionIds?: ReadonlySet<string>;
  /** Действия типов папок: `kindId -> Set<actionId>`. */
  folderActionIdsByKind?: ReadonlyMap<string, ReadonlySet<string>>;
  /** Сведения о типах задач портала: `typeId -> SchemeTaskTypeFacts`. */
  taskTypes: ReadonlyMap<string, SchemeTaskTypeFacts>;
  /** Живые идентификаторы атрибутов (`field_definitions.id`). */
  activeFieldIds: ReadonlySet<string>;
  /** Живые номера атрибутов (`field_definitions.number`) для проверки AST-формул. */
  activeFieldNumbers?: ReadonlySet<number>;
  /** Живые идентификаторы значений справочников (`dictionary_items.id`). */
  activeOptionIds?: ReadonlySet<string>;
}

/** Извлекает id атрибутов (`cf.<uuid>`) из условий/записей, игнорируя строковые литералы формул. */
export function collectFieldIdsFromUnknown(node: unknown, out: Set<string>): void {
  if (node === null || node === undefined) return;
  if (typeof node === 'string') {
    if (node.startsWith('cf.')) out.add(node.slice(3));
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) collectFieldIdsFromUnknown(item, out);
    return;
  }
  if (typeof node === 'object') {
    const record = node as Record<string, unknown>;
    if (record.kind === 'literal') return;
    if (typeof record.fieldId === 'string') out.add(record.fieldId);
    for (const value of Object.values(record)) {
      collectFieldIdsFromUnknown(value, out);
    }
  }
}

/** Извлекает номера атрибутов (`field_definitions.number`) из AST `FormulaNode`. */
export function collectFormulaFieldNumbers(node: unknown, out: Set<number>): void {
  if (node === null || node === undefined || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) collectFormulaFieldNumbers(item, out);
    return;
  }
  const r = node as Record<string, unknown>;
  if (r.kind === 'field' && typeof r.number === 'number') out.add(r.number);
  if (r.kind === 'ref_field' && typeof r.field === 'number') out.add(r.field);
  if (r.kind === 'aggregate' && typeof r.field === 'number') out.add(r.field);
  if (r.kind === 'registry_lookup') {
    if (typeof r.matchAttr === 'number') out.add(r.matchAttr);
    if (typeof r.returnAttr === 'number') out.add(r.returnAttr);
  }
  for (const value of Object.values(r)) collectFormulaFieldNumbers(value, out);
}

/** Проверяет достижимость всех стадий маршрута проекта из начальной стадии. */
function checkStageReachability(
  facts: ProjectSchemeValidationFacts,
  problems: ProjectSchemeProblem[],
): void {
  const initial = facts.projectStages.find((stage) => stage.isInitial);
  if (!initial || facts.projectStages.length <= 1) return;

  const reachable = new Set<string>([initial.id]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const transition of facts.projectTransitions) {
      const canStart = transition.fromStageId === null || reachable.has(transition.fromStageId);
      if (canStart && !reachable.has(transition.toStageId)) {
        reachable.add(transition.toStageId);
        changed = true;
      }
    }
  }

  for (const stage of facts.projectStages) {
    if (!reachable.has(stage.id)) {
      problems.push({
        code: 'unreachable_project_stage',
        severity: 'error',
        elementKind: 'stage',
        elementId: stage.id,
      });
    }
  }
}

/**
 * Проверяет документ схемы проекта по всем правилам #38 п.18.
 * Ошибки (`severity: 'error'`) блокируют сохранение; предупреждения показываются.
 */
export function checkProjectScheme(
  scheme: ProjectSchemeDocument,
  facts: ProjectSchemeValidationFacts,
): ProjectSchemeProblem[] {
  const problems: ProjectSchemeProblem[] = [];
  checkStageReachability(facts, problems);

  const treeById = new Map((facts.folderTree ?? []).map((node) => [node.id, node] as const));
  const areaById = new Map(scheme.areas.map((area) => [area.id, area] as const));
  const cardById = new Map(scheme.cards.map((card) => [card.id, card] as const));
  const roleFieldIds = new Set(facts.roles.map((role) => role.fieldId));
  const projectStageIds = new Set(facts.projectStages.map((s) => s.id));
  const projectTransitionIds = new Set(facts.projectTransitions.map((t) => t.id));

  // Проверка областей схемы и ссылок на значения списков в узлах дерева.
  for (const area of scheme.areas) {
    const treeNode = treeById.get(area.treeNodeId);
    if (!treeNode) {
      problems.push({
        code: 'missing_area',
        severity: 'error',
        elementKind: 'area',
        elementId: area.id,
      });
    } else if (facts.activeOptionIds && treeNode.allowedOptionIds) {
      const hasDeletedOption = treeNode.allowedOptionIds.some(
        (optId) => !facts.activeOptionIds!.has(optId),
      );
      if (hasDeletedOption) {
        problems.push({
          code: 'missing_option',
          severity: 'warning',
          elementKind: 'area',
          elementId: area.id,
        });
      }
    }
    if (area.condition) {
      const usedFields = new Set<string>();
      collectFieldIdsFromUnknown(area.condition, usedFields);
      for (const fieldId of usedFields) {
        if (!facts.activeFieldIds.has(fieldId)) {
          problems.push({
            code: 'missing_field',
            severity: 'error',
            elementKind: 'area',
            elementId: area.id,
          });
          break;
        }
      }
    }
  }

  // Входящие связи на каждую карточку для проверки `ask_assignee_only_auto`.
  const incomingByCard = new Map<string, { mode: 'auto' | 'by_button' }[]>();
  for (const edge of scheme.edges) {
    if (!edge.enabled) continue;
    if (edge.target.kind === 'card') {
      const list = incomingByCard.get(edge.target.cardId) ?? [];
      list.push({ mode: edge.mode });
      incomingByCard.set(edge.target.cardId, list);
    }
  }

  // Проверка карточек работ.
  const checkCard = (card: ProjectSchemeCard): void => {
    const area = card.areaId !== null ? areaById.get(card.areaId) : null;
    if (card.areaId !== null && !area) {
      problems.push({
        code: 'missing_area',
        severity: 'error',
        elementKind: 'card',
        elementId: card.id,
      });
    }

    const typeFacts = facts.taskTypes.get(card.typeId);
    if (!typeFacts || !typeFacts.allowedInProjectType) {
      problems.push({
        code: 'task_type_not_allowed',
        severity: 'error',
        elementKind: 'card',
        elementId: card.id,
      });
    } else if (typeFacts.folderKindId !== null) {
      const treeNode = area ? treeById.get(area.treeNodeId) : null;
      if (
        card.place === 'area_folder' &&
        (!treeNode || treeNode.kindId !== typeFacts.folderKindId)
      ) {
        problems.push({
          code: 'task_type_not_bound_to_folder',
          severity: 'error',
          elementKind: 'card',
          elementId: card.id,
        });
      }
    }

    if (card.assignee.kind === 'project_type_role' && !roleFieldIds.has(card.assignee.fieldId)) {
      problems.push({
        code: 'missing_role',
        severity: 'error',
        elementKind: 'card',
        elementId: card.id,
      });
    }

    const usedFields = new Set<string>();
    const usedNumbers = new Set<number>();
    collectFieldIdsFromUnknown(card.condition, usedFields);
    collectFieldIdsFromUnknown(card.fields, usedFields);
    collectFormulaFieldNumbers(card.condition, usedNumbers);
    collectFormulaFieldNumbers(card.title, usedNumbers);
    collectFormulaFieldNumbers(card.description, usedNumbers);
    collectFormulaFieldNumbers(card.fields, usedNumbers);
    if (card.quantity.kind === 'per_pick') {
      collectFieldIdsFromUnknown(card.quantity.field, usedFields);
      collectFieldIdsFromUnknown(card.quantity.targetFolderField, usedFields);
      collectFieldIdsFromUnknown(card.quantity.recipientField, usedFields);
      if (card.quantity.source === 'scheme_areas') {
        const areaRefs = [
          ...(card.quantity.areaIds ?? []),
          ...(card.quantity.defaultAreaIds ?? []),
        ];
        for (const areaId of areaRefs) {
          if (!areaById.has(areaId)) {
            problems.push({
              code: 'missing_area',
              severity: 'error',
              elementKind: 'card',
              elementId: card.id,
            });
            break;
          }
        }
      }
    }
    const hasMissingFieldId = [...usedFields].some((id) => !facts.activeFieldIds.has(id));
    const hasMissingFieldNumber =
      facts.activeFieldNumbers !== undefined &&
      [...usedNumbers].some((num) => !facts.activeFieldNumbers!.has(num));
    if (hasMissingFieldId || hasMissingFieldNumber) {
      problems.push({
        code: 'missing_field',
        severity: 'error',
        elementKind: 'card',
        elementId: card.id,
      });
    }

    if (card.createdBy === 'scheme' && card.assignee.kind === 'ask') {
      const incoming = incomingByCard.get(card.id) ?? [];
      if (incoming.length > 0 && incoming.every((edge) => edge.mode === 'auto')) {
        problems.push({
          code: 'ask_assignee_only_auto',
          severity: 'error',
          elementKind: 'card',
          elementId: card.id,
        });
      }
    }
  };

  for (const card of scheme.cards) checkCard(card);

  for (const edge of scheme.edges) {
    checkSchemeEdge({
      edge,
      facts,
      treeById,
      areaById,
      cardById,
      projectStageIds,
      projectTransitionIds,
      problems,
    });
  }

  for (const milestone of scheme.milestones) {
    if (!projectTransitionIds.has(milestone.transitionId)) {
      problems.push({
        code: 'missing_transition',
        severity: 'error',
        elementKind: 'milestone',
        elementId: milestone.transitionId,
      });
    }
  }

  checkAutoCycles(scheme, facts, problems);
  return problems;
}
