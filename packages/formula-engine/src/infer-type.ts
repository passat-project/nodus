import {
  FORMULA_SYSTEM_FIELD_BY_KEY,
  type CustomFieldType,
  type FormulaNode,
  type FormulaValueType,
} from '@nodus/contracts';

import { inferAggregateNode, inferRegistryLookupNode } from './infer-registry.js';
import {
  comparableTypes,
  inferCallNode,
  numericBinaryType,
  orderedTypes,
  pushTypeIssue,
  validateRefFieldSource,
} from './infer-type-helpers.js';
import type { FormulaRegistryMeta, FormulaTypeIssue, FormulaTypeResult } from './types.js';

/** Тип значения атрибута в языке формул: продолжительность — минуты (number),
 *  множественные поля (`multiple: true`) — массив id (list), одиночные ссылки —
 *  id (ref), текст/ссылка-путь/одиночный список — string. */
export function formulaTypeOfField(type: CustomFieldType, multiple = false): FormulaValueType {
  if (multiple) return 'list';
  switch (type) {
    case 'counter':
    case 'text':
    case 'long_text':
    case 'link':
    case 'enum':
      // Счётчик (#630) — номер-строка: выдан движком, в формулах не считается.
      return 'string';
    case 'number':
    case 'duration':
      return 'number';
    case 'money':
      return 'money';
    case 'date':
      return 'date';
    case 'datetime':
      return 'datetime';
    case 'bool':
      return 'boolean';
    case 'user':
    case 'department':
    case 'project':
    case 'counterparty':
    case 'task':
    case 'letter':
    case 'node':
    case 'registry_row':
      return 'ref';
  }
}

/** Рекурсивно выводит тип узла AST и накапливает ошибки типизации. */
function inferNode(
  node: FormulaNode,
  meta: FormulaRegistryMeta,
  path: string,
  issues: FormulaTypeIssue[],
): FormulaValueType | null {
  switch (node.kind) {
    case 'literal':
      if (typeof node.value === 'number') return 'number';
      if (typeof node.value === 'boolean') return 'boolean';
      return 'string';
    case 'field': {
      let refEntity: string | null = null;
      if (node.source.kind === 'ref_field') {
        refEntity = validateRefFieldSource(node.source.field, meta, path, issues);
        if (!refEntity) return null;
      }
      const field = meta.byNumber.get(node.number);
      if (!field) {
        return pushTypeIssue(
          issues,
          'attribute_deleted',
          path,
          `attribute ${node.number} is deleted`,
          node.number,
        );
      }
      // Контроль принадлежности `employeeCard` / `employeeOnly` (#1808 Р2).
      const isEmployeeSource =
        node.source.kind === 'current_user' ||
        node.source.kind === 'record_user' ||
        refEntity === 'employee';
      if (isEmployeeSource && field.employeeCard !== true) {
        return pushTypeIssue(
          issues,
          'source_forbidden',
          path,
          `attribute ${node.number} is not bound to employee card`,
          node.number,
        );
      }
      if (!isEmployeeSource && field.employeeOnly === true) {
        return pushTypeIssue(
          issues,
          'source_forbidden',
          path,
          `employee-only attribute ${node.number} cannot be read on ${node.source.kind}`,
          node.number,
        );
      }
      return formulaTypeOfField(field.type, field.multiple);
    }
    case 'system': {
      if (
        node.source.kind === 'ref_field' &&
        validateRefFieldSource(node.source.field, meta, path, issues, node.entity) === null
      ) {
        return null;
      }
      const spec = FORMULA_SYSTEM_FIELD_BY_KEY.get(`${node.entity}:${node.key}`);
      if (!spec)
        return pushTypeIssue(
          issues,
          'type_mismatch',
          path,
          `unknown system field ${node.entity}:${node.key}`,
        );
      return spec.type;
    }
    case 'op': {
      const types = node.args.map((arg, index) =>
        inferNode(arg, meta, `${path}.args.${index}`, issues),
      );
      const [left = null, right = null] = types;
      switch (node.op) {
        case 'concat':
          return 'string';
        case 'eq':
        case 'ne':
          if (!comparableTypes(left, right)) {
            return pushTypeIssue(issues, 'type_mismatch', path, 'comparison of different types');
          }
          return 'boolean';
        case 'lt':
        case 'le':
        case 'gt':
        case 'ge':
          if (!orderedTypes(left, right)) {
            return pushTypeIssue(issues, 'type_mismatch', path, 'ordering of incompatible types');
          }
          return 'boolean';
        case 'add':
        case 'sub':
        case 'mul':
        case 'div':
          return numericBinaryType(node.op, left, right, path, issues);
        default:
          return null;
      }
    }
    case 'call':
      return inferCallNode(node, meta, path, issues, inferNode);
    case 'aggregate':
      return inferAggregateNode(node, meta, path, issues, inferNode, pushTypeIssue);
    case 'registry_lookup':
      return inferRegistryLookupNode(node, meta, path, issues, inferNode, pushTypeIssue);
  }
}

/**
 * Статический тайпинг формулы (Р2): тип каждого узла выводится без
 * вычисления по каталогу функций и реестру атрибутов. Неизвестный атрибут
 * даёт `attribute_deleted` — формула сохраняется, ячейка покажет ошибку.
 */
export function inferType(ast: FormulaNode, meta: FormulaRegistryMeta): FormulaTypeResult {
  const issues: FormulaTypeIssue[] = [];
  const type = inferNode(ast, meta, '', issues);
  return { type, issues };
}
