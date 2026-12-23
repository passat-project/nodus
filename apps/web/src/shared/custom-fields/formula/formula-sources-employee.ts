import type {
  CustomFieldDefinition,
  FormulaAggregate,
  FormulaEntity,
  FormulaHostKind,
  FormulaSource,
} from '@nodus/contracts';
import { FORMULA_RECORD_USER_ROLES, FORMULA_SYSTEM_FIELDS, ui } from '@nodus/contracts';

/**
 * Типы дерева источников формул и построение веток сотрудника (#632, #814, #1808):
 * группа «Сотрудник» (`current_user` и роли записи) и раскрытие ссылочного поля типа `user`.
 */

/** Лист дерева источников (конкретный атрибут или системное поле сущности). */
export interface SourceLeaf {
  key: string;
  label: string;
  /** Атрибут (для плашки атрибута). */
  definition?: CustomFieldDefinition;
  /** Системное поле сущности (#632): название, срок, рег. номер… */
  system?: { entity: FormulaEntity; key: string };
  source: FormulaSource;
}

/** Узел дерева источников в левой палитре редактора формул. */
export interface SourceNode {
  key: string;
  label: string;
  /** Лист: вставка плашки атрибута. */
  leaf?: SourceLeaf;
  /** Ветка: раскрывается списком (вид папки → его атрибуты, ссылка → цель). */
  children?: SourceNode[];
  /** Открыть диалог агрегата с готовой выборкой. */
  aggregate?: FormulaAggregate;
  /** Пункт недоступен (нет родителя/проекта/связанных) — подсказка. */
  disabledHint?: string;
}

/** Группа источников левой панели редактора формул. */
export interface SourceGroup {
  key: string;
  label: string;
  items: SourceNode[];
}

/** Сортировка атрибутов по `sortOrder`, затем по названию (ru). */
function byName(left: CustomFieldDefinition, right: CustomFieldDefinition): number {
  return left.sortOrder - right.sortOrder || left.name.localeCompare(right.name, 'ru');
}

/** Формирует листья системных полей сущности для заданного источника. */
export function systemLeavesFor(
  entity: FormulaEntity,
  source: FormulaSource,
  keyPrefix: string,
): SourceNode[] {
  const labels = ui.formulas.systemFields as Record<string, Record<string, string>>;
  return FORMULA_SYSTEM_FIELDS.filter((field) => field.entity === entity).map((field) => ({
    key: `${keyPrefix}:sys:${field.key}`,
    label: labels[entity]?.[field.key] ?? field.key,
    leaf: {
      key: `${keyPrefix}:sys:${field.key}`,
      label: labels[entity]?.[field.key] ?? field.key,
      source,
      system: { entity, key: field.key },
    },
  }));
}

/** Формирует листья пользовательских атрибутов для заданного источника. */
export function leavesFor(
  definitions: readonly CustomFieldDefinition[],
  sourceOf: (definition: CustomFieldDefinition) => FormulaSource,
  keyPrefix: string,
): SourceNode[] {
  return [...definitions].sort(byName).map((definition) => ({
    key: `${keyPrefix}:${definition.number}`,
    label: definition.name,
    leaf: {
      key: `${keyPrefix}:${definition.number}`,
      label: definition.name,
      definition,
      source: sourceOf(definition),
    },
  }));
}

/** Строит группу источников «Сотрудник» (`current_user` и роли записи, #1808 Р1/Р2). */
export function buildEmployeeSourceGroup({
  hostKind,
  employeeDefinitions,
  allowCurrentUser,
}: {
  hostKind: FormulaHostKind;
  employeeDefinitions: readonly CustomFieldDefinition[];
  allowCurrentUser: boolean;
}): SourceGroup | null {
  const employeeItems: SourceNode[] = [];
  if (allowCurrentUser) {
    employeeItems.push({
      key: 'employee:current_user',
      label: ui.formulas.sources.currentUser,
      children: [
        ...systemLeavesFor('employee', { kind: 'current_user' }, 'emp-cur'),
        ...leavesFor(employeeDefinitions, () => ({ kind: 'current_user' }), 'emp-cur'),
      ],
    });
  }
  for (const role of FORMULA_RECORD_USER_ROLES[hostKind]) {
    const source: FormulaSource = { kind: 'record_user', role };
    employeeItems.push({
      key: `employee:record_user:${role}`,
      label: ui.formulas.sources.recordUserRoles[role],
      children: [
        ...systemLeavesFor('employee', source, `emp-role-${role}`),
        ...leavesFor(employeeDefinitions, () => source, `emp-role-${role}`),
      ],
    });
  }
  if (employeeItems.length === 0) return null;
  return {
    key: 'employee',
    label: ui.formulas.sourceGroups.employee,
    items: employeeItems,
  };
}

/** Строит дочерние элементы ссылки типа `user` (системный профиль сотрудника и `employeeCard`-атрибуты). */
export function buildUserRefChildren(
  fieldNumber: number,
  employeeDefinitions: readonly CustomFieldDefinition[],
): SourceNode[] {
  const source: FormulaSource = { kind: 'ref_field', field: fieldNumber };
  return [
    ...systemLeavesFor('employee', source, `ref-${fieldNumber}`),
    ...leavesFor(employeeDefinitions, () => source, `ref-${fieldNumber}`),
  ];
}
