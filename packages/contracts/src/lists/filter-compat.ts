import type { ConditionPredicate } from '../workflows/condition-query.js';
import type { FilterGroup, FilterRule } from './filter-query.schemas.js';
import type { ListEntity, SavedView } from './list-view.schemas.js';

/**
 * Совместимость со старыми плоскими фильтрами `ConditionPredicate[]` и реестр
 * встроенных пресетов портала (#1319).
 */

/** Встроенный пресет Задач «Открытые + завершённые за последние 14 дней». */
export const BUILTIN_TASK_RECENT_14D_ID = 'recent_14d';

/** Встроенный пресет Сотрудников «Работающие» (`status = active`, #1873). */
export const BUILTIN_EMPLOYEE_ACTIVE_ID = 'active';

/** Дерево условий системного дефолта Сотрудников `active` (`status = active`, #1873). */
export const BUILTIN_EMPLOYEE_ACTIVE_TREE: FilterGroup = {
  kind: 'group',
  logic: 'and',
  items: [{ kind: 'rule', field: 'status', op: 'eq', value: 'active' }],
};

/** Дерево условий системного дефолта Задач `recent_14d`. */
export const BUILTIN_TASK_RECENT_14D_TREE: FilterGroup = {
  kind: 'group',
  logic: 'or',
  items: [
    { kind: 'rule', field: 'systemState', op: 'ne', value: 'closed' },
    {
      kind: 'group',
      logic: 'and',
      items: [
        { kind: 'rule', field: 'systemState', op: 'eq', value: 'closed' },
        {
          kind: 'rule',
          field: 'completedAt',
          op: 'date_relative',
          value: { preset: 'last_n_days', days: 14 },
        },
      ],
    },
  ],
};

/** Реестр допустимых встроенных идентификаторов пресетов по сущностям (для валидации API → 422). */
export const BUILTIN_FILTER_IDS: Record<ListEntity, readonly string[]> = {
  task: [
    BUILTIN_TASK_RECENT_14D_ID,
    'attention',
    'all-available',
    'mine-decisions',
    'active',
    'mine-assignee',
    'mine-creator',
    'overdue',
    'awaiting',
    'done',
  ],
  letter: [
    'closed_unregistered',
    'action_required',
    'unanswered',
    'awaiting_my_close',
    'mine',
    'overdue',
    'confidential',
  ],
  folder: [],
  registry_row: [],
  project: ['attention', 'mine', 'managing', 'open', 'secret', 'archived'],
  employee: [BUILTIN_EMPLOYEE_ACTIVE_ID, 'invited', 'deactivated', 'all'],
  absence: ['absent', 'vacations', 'sick', 'trips', 'no-vacation', 'with-deactivated'],
  counterparty: [],
  meeting: ['standard', 'mine', 'company', 'all'],
  resource_booking: ['all', 'my_bookings', 'my_trips'],
  resource_type: ['active', 'with-archived', 'archived-only'],
  storage: [
    'heavy-50mb',
    'heavy-100mb',
    'video',
    'archives',
    'older-6m',
    'trash-admin',
    'trash-chat',
  ],
};

/** Проверяет, существует ли встроенный пресет `builtinId` для указанной сущности. */
export function isValidBuiltinFilterId(entity: ListEntity, builtinId: string): boolean {
  return BUILTIN_FILTER_IDS[entity].includes(builtinId);
}

/** Строгий формат UUID в нижнем регистре (совместим с `filterViewKeySchema`, #1925). */
const LOWER_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Префикс per-type поверхности журнала задач (`tasks.list.type.<uuid>` / `tasks.kanban.type.<uuid>`, #1925). */
const TASK_TYPE_JOURNAL_VIEW_KEY_RE =
  /^tasks\.(?:list|kanban)\.type\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Формирует ключ поверхности журнала задач (список/канбан) с опциональной привязкой к типу задач (#1925).
 * Приводит `typeId` к нижнему регистру и отбрасывает невалидные строки, чтобы ключ всегда соответствовал
 * серверной схеме `filterViewKeySchema` (`/^[a-z0-9._-]+$/`).
 */
export function taskJournalViewKey(view: 'list' | 'kanban', typeId?: string): string {
  const normalized = typeId?.trim().toLowerCase();
  return normalized && LOWER_UUID_RE.test(normalized)
    ? `tasks.${view}.type.${normalized}`
    : `tasks.${view}`;
}

/** Проверяет, относится ли `viewKey` к отдельной поверхности конкретного типа задач в журнале (#1925). */
export function isTaskTypeJournalViewKey(viewKey: string): boolean {
  return TASK_TYPE_JOURNAL_VIEW_KEY_RE.test(viewKey);
}

/** Возвращает встроенный системный дефолт по `viewKey` (до переопределения администратором). */
export function systemBuiltinDefaultForViewKey(viewKey: string): string | null {
  if (
    viewKey === 'tasks.list' ||
    viewKey === 'tasks.kanban' ||
    isTaskTypeJournalViewKey(viewKey) ||
    viewKey === 'projects.tasks' ||
    viewKey === 'projects.kanban' ||
    viewKey === 'project.tasks.list' ||
    viewKey === 'project.tasks.kanban' ||
    viewKey === 'directory.tasks'
  ) {
    return BUILTIN_TASK_RECENT_14D_ID;
  }
  if (viewKey === 'directory.employees') {
    return BUILTIN_EMPLOYEE_ACTIVE_ID;
  }
  return null;
}

/** Возвращает дерево условий встроенного пресета по его id, если он известен. */
export function builtinFilterTreeById(builtinId: string): FilterGroup | null {
  if (builtinId === BUILTIN_TASK_RECENT_14D_ID) return BUILTIN_TASK_RECENT_14D_TREE;
  if (builtinId === BUILTIN_EMPLOYEE_ACTIVE_ID) return BUILTIN_EMPLOYEE_ACTIVE_TREE;
  return null;
}

/** Конвертирует один легаси-предикат `#435/#635` в правило `FilterRule`. */
function predicateToFilterRule(pred: ConditionPredicate, entity: ListEntity): FilterRule | null {
  switch (pred.kind) {
    case 'type_is':
      return {
        kind: 'rule',
        field: entity === 'folder' ? 'kind' : 'type',
        op: 'eq',
        value: pred.typeId,
      };
    case 'type_in':
      return {
        kind: 'rule',
        field: entity === 'folder' ? 'kind' : 'type',
        op: 'in',
        value: [...pred.typeIds],
      };
    case 'stage_is':
      return { kind: 'rule', field: 'stage', op: 'eq', value: pred.stageId };
    case 'system_state':
      return { kind: 'rule', field: 'systemState', op: 'eq', value: pred.state };
    case 'outcome':
      return { kind: 'rule', field: 'outcome', op: 'eq', value: pred.outcome };
    case 'result_issued':
      return { kind: 'rule', field: 'resultIssued', op: 'eq', value: true };
    case 'field': {
      if (pred.op === 'filled') {
        return { kind: 'rule', field: pred.field, op: 'not_empty' };
      }
      if (pred.op === 'not_filled') {
        return { kind: 'rule', field: pred.field, op: 'empty' };
      }
      if (pred.value === undefined || pred.value === null) return null;
      if (pred.op === 'in_any') {
        const arr = Array.isArray(pred.value) ? pred.value : [String(pred.value)];
        if (arr.length === 0) return null;
        return { kind: 'rule', field: pred.field, op: 'in', value: arr };
      }
      if (Array.isArray(pred.value)) {
        if (pred.value.length === 0) return null;
        return {
          kind: 'rule',
          field: pred.field,
          op: pred.op === 'ne' ? 'not_in' : 'in',
          value: pred.value,
        };
      }
      return {
        kind: 'rule',
        field: pred.field,
        op: pred.op,
        value: pred.value,
      };
    }
  }
}

/** Преобразует плоский легаси-фильтр `ConditionPredicate[]` в дерево `FilterGroup` (AND). */
export function legacyPredicatesToFilterTree(
  predicates: readonly ConditionPredicate[],
  entity: ListEntity = 'task',
): FilterGroup {
  const items: FilterRule[] = [];
  for (const p of predicates) {
    const rule = predicateToFilterRule(p, entity);
    if (rule) items.push(rule);
  }
  return { kind: 'group', logic: 'and', items };
}

/** Возвращает актуальное дерево условий сохранённого фильтра (с автоконвертацией легаси `filter`). */
export function effectiveFilterTree(
  view: Pick<SavedView, 'entity' | 'filter' | 'filterTree'>,
): FilterGroup {
  if (view.filterTree) return view.filterTree;
  return legacyPredicatesToFilterTree(view.filter, view.entity);
}
