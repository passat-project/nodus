import {
  FORMULA_FUNCTION_BY_ID,
  FORMULA_SYSTEM_FIELD_BY_KEY,
  type CustomFieldType,
  type FormulaNode,
  type FormulaValueType,
} from '@nodus/contracts';

import { inferAggregateNode, inferRegistryLookupNode } from './infer-registry.js';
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

function issue(
  issues: FormulaTypeIssue[],
  code: FormulaTypeIssue['code'],
  path: string,
  message: string,
  number?: number,
): null {
  issues.push({ code, path, message, ...(number === undefined ? {} : { number }) });
  return null;
}

/** Совместимость аргумента с ожидаемым типом. `string` принимает любой
 *  скаляр (текстовые функции Excel приводят число/флаг к тексту); `date`
 *  принимает и `datetime`; null — тип неизвестен, проверка откладывается. */
function accepts(expected: FormulaValueType, actual: FormulaValueType | null): boolean {
  if (actual === null || actual === expected) return true;
  if (expected === 'string') {
    return (
      actual === 'number' ||
      actual === 'boolean' ||
      actual === 'date' ||
      actual === 'datetime' ||
      actual === 'money' ||
      actual === 'ref' ||
      actual === 'list'
    );
  }
  if (expected === 'date' && actual === 'datetime') return true;
  return false;
}

function comparable(left: FormulaValueType | null, right: FormulaValueType | null): boolean {
  if (left === null || right === null) return true;
  return left === right;
}

function ordered(left: FormulaValueType | null, right: FormulaValueType | null): boolean {
  if (!comparable(left, right)) return false;
  return (
    left === null ||
    left === 'number' ||
    left === 'string' ||
    left === 'date' ||
    left === 'datetime' ||
    left === 'money'
  );
}

function numericBinary(
  op: 'add' | 'sub' | 'mul' | 'div',
  left: FormulaValueType | null,
  right: FormulaValueType | null,
  path: string,
  issues: FormulaTypeIssue[],
): FormulaValueType | null {
  if (left === null || right === null) return null;
  const bothNumber = left === 'number' && right === 'number';
  const bothMoney = left === 'money' && right === 'money';
  switch (op) {
    case 'add':
    case 'sub':
      if (bothNumber) return 'number';
      if (bothMoney) return 'money';
      return issue(issues, 'type_mismatch', path, `${op} needs two numbers or two money values`);
    case 'mul':
      if (bothNumber) return 'number';
      if ((left === 'money' && right === 'number') || (left === 'number' && right === 'money')) {
        return 'money';
      }
      return issue(issues, 'type_mismatch', path, 'money can be multiplied only by a number');
    case 'div':
      if (bothNumber) return 'number';
      if (left === 'money' && right === 'number') return 'money';
      if (bothMoney) return 'number';
      return issue(issues, 'type_mismatch', path, 'division needs a number or same-currency money');
  }
}

/** Допустимые ссылочные типы атрибутов для источника `ref_field` и соответствующая им сущность формулы. */
const REF_FIELD_ENTITY_MAP: Readonly<Partial<Record<CustomFieldType, string>>> = {
  task: 'task',
  letter: 'letter',
  node: 'node',
  project: 'project',
  counterparty: 'counterparty',
  registry_row: 'registry_row',
  user: 'employee',
};

/**
 * Проверяет корректность атрибута-ссылки для источника `ref_field` (#1808 Р2/Р3):
 * атрибут должен существовать, быть одиночным (`!multiple`) и иметь допустимый ссылочный тип;
 * возвращает целевую сущность (или `null` при ошибке).
 */
function validateRefFieldSource(
  refNumber: number,
  meta: FormulaRegistryMeta,
  path: string,
  issues: FormulaTypeIssue[],
  expectedEntity?: string,
): string | null {
  const refField = meta.byNumber.get(refNumber);
  if (!refField) {
    issue(issues, 'attribute_deleted', path, `ref attribute ${refNumber} is deleted`, refNumber);
    return null;
  }
  const targetEntity = REF_FIELD_ENTITY_MAP[refField.type];
  if (refField.multiple === true || !targetEntity) {
    issue(
      issues,
      'type_mismatch',
      path,
      `attribute ${refNumber} is not a single record reference`,
      refNumber,
    );
    return null;
  }
  if (expectedEntity !== undefined && targetEntity !== expectedEntity) {
    issue(
      issues,
      'type_mismatch',
      path,
      `ref attribute ${refNumber} (${targetEntity}) does not match entity ${expectedEntity}`,
      refNumber,
    );
    return null;
  }
  return targetEntity;
}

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
        return issue(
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
        return issue(
          issues,
          'source_forbidden',
          path,
          `attribute ${node.number} is not bound to employee card`,
          node.number,
        );
      }
      if (!isEmployeeSource && field.employeeOnly === true) {
        return issue(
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
        return issue(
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
          if (!comparable(left, right)) {
            return issue(issues, 'type_mismatch', path, 'comparison of different types');
          }
          return 'boolean';
        case 'lt':
        case 'le':
        case 'gt':
        case 'ge':
          if (!ordered(left, right)) {
            return issue(issues, 'type_mismatch', path, 'ordering of incompatible types');
          }
          return 'boolean';
        case 'add':
        case 'sub':
        case 'mul':
        case 'div':
          return numericBinary(node.op, left, right, path, issues);
        default:
          return null;
      }
    }
    case 'call': {
      const spec = FORMULA_FUNCTION_BY_ID.get(node.fn);
      if (!spec) {
        return issue(issues, 'type_mismatch', path, `unknown function ${node.fn}`);
      }
      if (node.args.length < spec.minArgs || node.args.length > spec.maxArgs) {
        return issue(issues, 'arity', path, `${node.fn} has wrong argument count`);
      }
      const types = node.args.map((arg, index) =>
        inferNode(arg, meta, `${path}.args.${index}`, issues),
      );
      if (node.fn === 'if') {
        const [condition = null, whenTrue = null, whenFalse = null] = types;
        if (!accepts('boolean', condition)) {
          issue(issues, 'type_mismatch', `${path}.args.0`, 'condition must be boolean');
        }
        if (whenTrue !== null && whenFalse !== null && whenTrue !== whenFalse) {
          return issue(issues, 'type_mismatch', path, 'branches of ЕСЛИ must have the same type');
        }
        return whenTrue ?? whenFalse;
      }
      if (node.fn === 'contains') {
        const [container = null, needle = null] = types;
        // `СОДЕРЖИТ` (#1808 Р1): `(list, string|ref) → boolean` или `(string, string) → boolean`.
        if (container !== null && container !== 'list' && container !== 'string') {
          issue(
            issues,
            'type_mismatch',
            `${path}.args.0`,
            `contains expects list or string, got ${container}`,
          );
        }
        if (
          needle !== null &&
          needle !== 'string' &&
          !(container === 'list' && needle === 'ref') &&
          !(container === null && needle === 'ref')
        ) {
          issue(
            issues,
            'type_mismatch',
            `${path}.args.1`,
            `contains expects string or ref needle, got ${needle}`,
          );
        }
        return 'boolean';
      }
      if (node.fn === 'text') {
        const [first = null, fmt = null] = types;
        // `ТЕКСТ` принимает число или дату/дату-время (`date`, #1616) и строковый формат.
        if (!accepts('number', first) && !accepts('date', first)) {
          issue(
            issues,
            'type_mismatch',
            `${path}.args.0`,
            `text expects number or date, got ${first}`,
          );
        }
        if (!accepts('string', fmt)) {
          issue(issues, 'type_mismatch', `${path}.args.1`, `text expects string, got ${fmt}`);
        }
        return 'string';
      }
      types.forEach((type, index) => {
        const expected = spec.args[Math.min(index, spec.args.length - 1)]!;
        if (!accepts(expected, type)) {
          issue(
            issues,
            'type_mismatch',
            `${path}.args.${index}`,
            `${node.fn} expects ${expected}, got ${type}`,
          );
        }
      });
      return spec.result === 'arg2' ? (types[1] ?? null) : spec.result;
    }
    case 'aggregate':
      return inferAggregateNode(node, meta, path, issues, inferNode, issue);
    case 'registry_lookup':
      return inferRegistryLookupNode(node, meta, path, issues, inferNode, issue);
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
