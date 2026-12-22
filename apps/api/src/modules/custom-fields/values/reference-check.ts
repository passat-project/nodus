import type { CustomFieldValue } from '@nodus/contracts';

import type { CustomFieldIssue, DefinitionFacts } from './value-validator.js';

/**
 * Сверка одного значения с фактами портов (#431/Р2, #1748 множественность 9 типов,
 * #1749 универсальный `settings.filterTree`): вынесено из `CustomFieldValueValidator`
 * ради лимита строк файла (I5); факты собирает `checkReferences` пачками по виду ссылки.
 */
export interface ReferenceFacts {
  scalarIds: (value: CustomFieldValue) => string[];
  knownUsers: ReadonlySet<string>;
  activeUsers: ReadonlySet<string>;
  departmentById: ReadonlyMap<string, { id: string; name: string; isActive: boolean }>;
  itemById: ReadonlyMap<
    string,
    { id: string; dictionaryId: string; name: string; isActive: boolean }
  >;
  currencyById: ReadonlyMap<
    string,
    { id: string; dictionaryId: string; name: string; isActive: boolean }
  >;
  activeCounterparties: ReadonlySet<string>;
  visibleProjects: ReadonlySet<string>;
  visibleTasks: ReadonlySet<string>;
  visibleLetters: ReadonlySet<string>;
  visibleNodes: ReadonlySet<string>;
  /** Системно-доверенные множества существующих записей для точечных полей (#636). */
  trustedAll?: boolean;
  trustedFieldIds?: ReadonlySet<string>;
  trustedProjects?: ReadonlySet<string>;
  trustedTasks?: ReadonlySet<string>;
  trustedLetters?: ReadonlySet<string>;
  trustedNodes?: ReadonlySet<string>;
  visibleRegistryRows?: ReadonlySet<string>;
  /** Уже сохранённые в записи ID по каждому `fieldId` — не блокируются архивом и `filterTree` (#1749). */
  preservedIdsByField?: ReadonlyMap<string, ReadonlySet<string>>;
  /** ID, прошедшие `settings.filterTree` по каждому `fieldId` (#1749). */
  filterMatchedByField?: ReadonlyMap<string, ReadonlySet<string>>;
}

/** Извлекает список строковых ID из одиночного или множественного значения атрибута. */
export function extractScalarIds(value: CustomFieldValue | null | undefined): string[] {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string');
  return typeof value === 'string' ? [value] : [];
}

/** Собирает батчи идентификаторов ссылок по типам полей для пакетной проверки портов. */
export function collectReferenceBatches(
  checkable: readonly { definition: DefinitionFacts; value: CustomFieldValue }[],
  isFieldTrusted: (fieldId: string) => boolean,
  preservedIdsByField?: ReadonlyMap<string, ReadonlySet<string>>,
) {
  const sets = {
    user: new Set<string>(),
    dept: new Set<string>(),
    item: new Set<string>(),
    curr: new Set<string>(),
    cp: new Set<string>(),
    proj: new Set<string>(),
    tProj: new Set<string>(),
    task: new Set<string>(),
    tTask: new Set<string>(),
    letter: new Set<string>(),
    tLetter: new Set<string>(),
    node: new Set<string>(),
    tNode: new Set<string>(),
  };
  const registryChecks: Array<{ fieldId: string; rowId: string; registryId: string }> = [];
  const scalarIds = (value: CustomFieldValue): string[] =>
    Array.isArray(value) ? value : [String(value)];

  for (const { definition, value } of checkable) {
    const fTrusted = isFieldTrusted(definition.id);
    const preserved = preservedIdsByField?.get(definition.id);
    const newIds = () => scalarIds(value).filter((id) => !preserved?.has(id));
    switch (definition.type) {
      case 'user':
        for (const id of newIds()) sets.user.add(id);
        break;
      case 'department':
        for (const id of newIds()) sets.dept.add(id);
        break;
      case 'enum':
        for (const id of newIds()) sets.item.add(id);
        break;
      case 'money':
        sets.curr.add((value as { currencyId: string }).currencyId);
        break;
      case 'counterparty':
        for (const id of newIds()) sets.cp.add(id);
        break;
      case 'project':
        for (const id of newIds()) (fTrusted ? sets.tProj : sets.proj).add(id);
        break;
      case 'task':
        for (const id of newIds()) (fTrusted ? sets.tTask : sets.task).add(id);
        break;
      case 'letter':
        for (const id of newIds()) (fTrusted ? sets.tLetter : sets.letter).add(id);
        break;
      case 'node':
        for (const id of newIds()) (fTrusted ? sets.tNode : sets.node).add(id);
        break;
      case 'registry_row':
        if (definition.settings.registryId) {
          for (const id of newIds()) {
            registryChecks.push({
              fieldId: definition.id,
              rowId: id,
              registryId: definition.settings.registryId,
            });
          }
        }
        break;
      default:
        break;
    }
  }
  return { sets, registryChecks, scalarIds };
}

/** Сверка одного значения с фактами портов (права доступа → активность → `filterTree`). */
export function checkOne(
  input: {
    definition: DefinitionFacts;
    value: CustomFieldValue;
  } & ReferenceFacts,
): Pick<CustomFieldIssue, 'reason' | 'message'> | null {
  const { definition, value, scalarIds } = input;
  const fieldTrusted = Boolean(input.trustedAll || input.trustedFieldIds?.has(definition.id));
  const preserved = input.preservedIdsByField?.get(definition.id);
  const newIds = scalarIds(value).filter((id) => !preserved?.has(id));

  // Проверка `filterTree` только для новых видимых/активных ID (#1749).
  const checkFilter = (): Pick<CustomFieldIssue, 'reason' | 'message'> | null => {
    if (fieldTrusted || newIds.length === 0) return null;
    const matched = input.filterMatchedByField?.get(definition.id);
    if (!matched) return null;
    return newIds.every((id) => matched.has(id))
      ? null
      : { reason: 'filter_mismatch', message: 'Value does not match field filter' };
  };

  switch (definition.type) {
    case 'user': {
      if (!newIds.every((id) => input.knownUsers.has(id))) {
        return { reason: 'not_found', message: 'User not found' };
      }
      if (!newIds.every((id) => input.activeUsers.has(id))) {
        return { reason: 'inactive', message: 'User is deactivated' };
      }
      return checkFilter();
    }
    case 'department': {
      for (const id of newIds) {
        const department = input.departmentById.get(id);
        if (!department) return { reason: 'not_found', message: 'Department not found' };
        if (!department.isActive) {
          return { reason: 'inactive', message: 'Department is archived' };
        }
      }
      return null;
    }
    case 'enum': {
      for (const id of newIds) {
        const item = input.itemById.get(id);
        if (!item || item.dictionaryId !== definition.settings.dictionaryId) {
          return { reason: 'not_found', message: 'Dictionary item not found' };
        }
        if (!item.isActive) return { reason: 'inactive', message: 'Dictionary item archived' };
      }
      return null;
    }
    case 'money': {
      const currency = input.currencyById.get((value as { currencyId: string }).currencyId);
      if (!currency) return { reason: 'not_found', message: 'Currency not found' };
      return currency.isActive ? null : { reason: 'inactive', message: 'Currency archived' };
    }
    case 'project': {
      // Видимый актёру проект (или существующий для доверенного поля) — без оракула секретности.
      const set = fieldTrusted ? input.trustedProjects : input.visibleProjects;
      if (!newIds.every((id) => set?.has(id))) {
        return { reason: 'not_found', message: 'Project not found or not visible' };
      }
      return checkFilter();
    }
    case 'task': {
      const set = fieldTrusted ? input.trustedTasks : input.visibleTasks;
      if (!newIds.every((id) => set?.has(id))) {
        return { reason: 'not_found', message: 'Task not found or not visible' };
      }
      return checkFilter();
    }
    case 'letter': {
      const set = fieldTrusted ? input.trustedLetters : input.visibleLetters;
      if (!newIds.every((id) => set?.has(id))) {
        return { reason: 'not_found', message: 'Letter not found or not visible' };
      }
      return checkFilter();
    }
    case 'node': {
      const set = fieldTrusted ? input.trustedNodes : input.visibleNodes;
      if (!newIds.every((id) => set?.has(id))) {
        return { reason: 'not_found', message: 'Node not found or not visible' };
      }
      return checkFilter();
    }
    case 'registry_row': {
      // Строка реестра существует, принадлежит целевому реестру и видима актору (#636).
      if (!newIds.every((id) => input.visibleRegistryRows?.has(`${definition.id}:${id}`))) {
        return { reason: 'not_found', message: 'Registry row not found or not visible' };
      }
      return checkFilter();
    }
    case 'counterparty': {
      if (!newIds.every((id) => input.activeCounterparties.has(id))) {
        return { reason: 'not_found', message: 'Counterparty not found or archived' };
      }
      return checkFilter();
    }
    default:
      return null;
  }
}
