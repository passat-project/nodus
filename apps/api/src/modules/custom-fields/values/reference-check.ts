import type { CustomFieldValue } from '@nodus/contracts';

import type { CustomFieldIssue, DefinitionFacts } from './value-validator.js';

/** Сверка одного значения с фактами портов (#431/Р2): вынесено из
 *  CustomFieldValueValidator ради лимита строк файла (I5); факты
 *  собирает checkReferences валидатора пачками по виду ссылки. */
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
  /** Карта projectId → typeId для проверки ограничения типов проектов `settings.projectTypeIds` (#1616). */
  projectTypeById?: ReadonlyMap<string, string>;
  trustedTasks?: ReadonlySet<string>;
  trustedLetters?: ReadonlySet<string>;
  trustedNodes?: ReadonlySet<string>;
  visibleRegistryRows?: ReadonlySet<string>;
}

/** Собирает батчи идентификаторов ссылок по типам полей для пакетной проверки портов. */
export function collectReferenceBatches(
  checkable: readonly { definition: DefinitionFacts; value: CustomFieldValue }[],
  isFieldTrusted: (fieldId: string) => boolean,
) {
  const sets = {
    user: new Set<string>(),
    dept: new Set<string>(),
    item: new Set<string>(),
    curr: new Set<string>(),
    cp: new Set<string>(),
    proj: new Set<string>(),
    tProj: new Set<string>(),
    typedProj: new Set<string>(),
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
    switch (definition.type) {
      case 'user':
      case 'users':
        for (const id of scalarIds(value)) sets.user.add(id);
        break;
      case 'department':
        sets.dept.add(String(value));
        break;
      case 'enum':
      case 'multienum':
        for (const id of scalarIds(value)) sets.item.add(id);
        break;
      case 'money':
        sets.curr.add((value as { currencyId: string }).currencyId);
        break;
      case 'counterparty':
        sets.cp.add(String(value));
        break;
      case 'project': {
        const projectId = String(value);
        (fTrusted ? sets.tProj : sets.proj).add(projectId);
        if ((definition.settings.projectTypeIds?.length ?? 0) > 0) sets.typedProj.add(projectId);
        break;
      }
      case 'task':
        (fTrusted ? sets.tTask : sets.task).add(String(value));
        break;
      case 'letter':
        (fTrusted ? sets.tLetter : sets.letter).add(String(value));
        break;
      case 'node':
        (fTrusted ? sets.tNode : sets.node).add(String(value));
        break;
      case 'registry_row':
        if (definition.settings.registryId) {
          registryChecks.push({
            fieldId: definition.id,
            rowId: String(value),
            registryId: definition.settings.registryId,
          });
        }
        break;
      default:
        break;
    }
  }
  return { sets, registryChecks, scalarIds };
}

/** Сверка одного значения с фактами портов. */
export function checkOne(
  input: {
    definition: DefinitionFacts;
    value: CustomFieldValue;
  } & ReferenceFacts,
): Pick<CustomFieldIssue, 'reason' | 'message'> | null {
  const { definition, value, scalarIds } = input;
  const fieldTrusted = Boolean(input.trustedAll || input.trustedFieldIds?.has(definition.id));
  switch (definition.type) {
    case 'user':
    case 'users': {
      const ids = scalarIds(value);
      if (!ids.every((id) => input.knownUsers.has(id))) {
        return { reason: 'not_found', message: 'User not found' };
      }
      return ids.every((id) => input.activeUsers.has(id))
        ? null
        : { reason: 'inactive', message: 'User is deactivated' };
    }
    case 'department': {
      const department = input.departmentById.get(String(value));
      if (!department) return { reason: 'not_found', message: 'Department not found' };
      return department.isActive ? null : { reason: 'inactive', message: 'Department is archived' };
    }
    case 'enum':
    case 'multienum': {
      for (const id of scalarIds(value)) {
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
      // Видимый актёру проект (или существующий для доверенного поля, #636) — без оракула секретности.
      const projectId = String(value);
      const set = fieldTrusted ? input.trustedProjects : input.visibleProjects;
      if (!set?.has(projectId)) {
        return { reason: 'not_found', message: 'Project not found or not visible' };
      }
      // Проверка разрешённых типов проектов атрибута (#1616) выполняется после проверки видимости.
      const allowedTypes = definition.settings.projectTypeIds;
      if (allowedTypes && allowedTypes.length > 0 && input.projectTypeById) {
        const typeId = input.projectTypeById.get(projectId);
        if (!typeId || !allowedTypes.includes(typeId)) {
          return { reason: 'not_found', message: 'Project type is not allowed for this field' };
        }
      }
      return null;
    }
    case 'task': {
      const set = fieldTrusted ? input.trustedTasks : input.visibleTasks;
      return set?.has(String(value))
        ? null
        : { reason: 'not_found', message: 'Task not found or not visible' };
    }
    case 'letter': {
      const set = fieldTrusted ? input.trustedLetters : input.visibleLetters;
      return set?.has(String(value))
        ? null
        : { reason: 'not_found', message: 'Letter not found or not visible' };
    }
    case 'node': {
      const set = fieldTrusted ? input.trustedNodes : input.visibleNodes;
      return set?.has(String(value))
        ? null
        : { reason: 'not_found', message: 'Node not found or not visible' };
    }
    case 'registry_row':
      // Строка реестра существует, принадлежит целевому реестру и видима актору (#636).
      return input.visibleRegistryRows?.has(`${definition.id}:${String(value)}`)
        ? null
        : { reason: 'not_found', message: 'Registry row not found or not visible' };
    case 'counterparty':
      return input.activeCounterparties.has(String(value))
        ? null
        : { reason: 'not_found', message: 'Counterparty not found or archived' };
    default:
      return null;
  }
}
