import { customFieldIdOfKey, type DeciderSource } from '@nodus/contracts';

/** Минимум задачи для расчёта решающих (#433). */
export interface DeciderTaskRow {
  id: string;
  workflowId: string;
  stageId: string;
  systemState: string;
  creatorId: string;
  assigneeId: string;
  projectId: string | null;
  confidential: boolean;
  customFields: Record<string, unknown>;
}

/** Контекст актора для одной задачи: факты + вакантные переходы. */
export interface DeciderTaskContext {
  facts: import('@nodus/contracts').WorkflowDeciderFacts;
  vacantTransitionIds: ReadonlySet<string>;
}

/** Значения user-полей задачи: id определения → id сотрудников. */
export function fieldUserIdsOf(
  task: DeciderTaskRow,
  sources: readonly DeciderSource[],
  userFieldIds: ReadonlySet<string>,
): Record<string, readonly string[]> {
  const result: Record<string, readonly string[]> = {};
  for (const source of sources) {
    if (source.kind !== 'field') continue;
    const fieldId = customFieldIdOfKey(source.field);
    if (fieldId && userFieldIds.has(fieldId)) {
      result[fieldId] = userIdsOf(task.customFields[fieldId]);
    }
  }
  return result;
}

/** Значение user-поля → массив id (скаляр `user` читается как один id). */
export function userIdsOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string');
  return typeof value === 'string' ? [value] : [];
}

/** Флаги реально используемых источников `decider_in` в переходах (PERF-04). */
export interface DeciderSourceNeeds {
  needFields: boolean;
  needManagers: boolean;
  needProjectRoles: boolean;
  projectTypeRoleFieldIds: readonly string[];
}

/** Определяет, какие внешние источники нужны для вычисления списка переходов `decider_in`. */
export function deciderSourceNeeds(
  transitions: readonly { sources: readonly DeciderSource[] }[],
): DeciderSourceNeeds {
  let needFields = false;
  let needManagers = false;
  let needProjectRoles = false;
  const typeRoles = new Set<string>();
  for (const transition of transitions) {
    for (const source of transition.sources) {
      if (source.kind === 'field') needFields = true;
      else if (source.kind === 'manager_of') needManagers = true;
      else if (source.kind === 'project_role') needProjectRoles = true;
      else if (source.kind === 'project_type_role') typeRoles.add(source.fieldId);
    }
  }
  return { needFields, needManagers, needProjectRoles, projectTypeRoleFieldIds: [...typeRoles] };
}

/** id user-полей из определений области (только `user`/`users`). */
export function userFieldIdsOf(
  definitions: readonly { id: string; type: string }[],
): ReadonlySet<string> {
  return new Set(
    definitions
      .filter((definition) => definition.type === 'user' || definition.type === 'users')
      .map((definition) => definition.id),
  );
}

/** Собирает объект `WorkflowDeciderFacts` для одной задачи из предзагруженных справочников. */
export function buildDeciderFacts(args: {
  actorId: string;
  task: DeciderTaskRow;
  sources: readonly DeciderSource[];
  managers: ReadonlyMap<string, string>;
  roles: Readonly<Record<string, readonly import('@nodus/contracts').ProjectRole[]>>;
  projectTypeRoleFieldIds?: ReadonlySet<string>;
  userFieldIds: ReadonlySet<string>;
  needFields: boolean;
}): import('@nodus/contracts').WorkflowDeciderFacts {
  const {
    actorId,
    task,
    sources,
    managers,
    roles,
    projectTypeRoleFieldIds,
    userFieldIds,
    needFields,
  } = args;
  return {
    userId: actorId,
    creatorId: task.creatorId,
    assigneeId: task.assigneeId,
    creatorManagerId: managers.get(task.creatorId) ?? null,
    assigneeManagerId: managers.get(task.assigneeId) ?? null,
    projectRoles: new Set(task.projectId ? (roles[task.projectId] ?? []) : []),
    ...(projectTypeRoleFieldIds ? { projectTypeRoleFieldIds } : {}),
    fieldUserIds: needFields ? fieldUserIdsOf(task, sources, userFieldIds) : {},
    userFieldIds,
  };
}
