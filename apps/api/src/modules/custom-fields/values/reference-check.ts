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
  trustedTasks?: ReadonlySet<string>;
  trustedLetters?: ReadonlySet<string>;
  trustedNodes?: ReadonlySet<string>;
  visibleRegistryRows?: ReadonlySet<string>;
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
      const set = fieldTrusted ? input.trustedProjects : input.visibleProjects;
      return set?.has(String(value))
        ? null
        : { reason: 'not_found', message: 'Project not found or not visible' };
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
