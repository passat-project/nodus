import {
  FORMULA_FUNCTION_BY_ID,
  type CustomFieldType,
  type FormulaNode,
  type FormulaValueType,
} from '@nodus/contracts';

import type { FormulaRegistryMeta, FormulaTypeIssue } from './types.js';

/**
 * Хелперы статического вывода типа узлов формулы (`inferType`).
 * Вынесено из `infer-type.ts` (лимит строк, I5).
 */

/** Регистрирует проблему статического вывода типа и возвращает `null`. */
export function pushTypeIssue(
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
export function acceptsType(expected: FormulaValueType, actual: FormulaValueType | null): boolean {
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

/** Проверяет, допустимо ли сравнение двух выведенных типов на равенство. */
export function comparableTypes(
  left: FormulaValueType | null,
  right: FormulaValueType | null,
): boolean {
  if (left === null || right === null) return true;
  return left === right;
}

/** Проверяет, допустимо ли сравнение двух типов по порядку (`<`, `<=`, `>`, `>=`). */
export function orderedTypes(
  left: FormulaValueType | null,
  right: FormulaValueType | null,
): boolean {
  if (!comparableTypes(left, right)) return false;
  return (
    left === null ||
    left === 'number' ||
    left === 'string' ||
    left === 'date' ||
    left === 'datetime' ||
    left === 'money'
  );
}

/** Выводит результирующий тип бинарной арифметической операции над числами и деньгами. */
export function numericBinaryType(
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
      return pushTypeIssue(
        issues,
        'type_mismatch',
        path,
        `${op} needs two numbers or two money values`,
      );
    case 'mul':
      if (bothNumber) return 'number';
      if ((left === 'money' && right === 'number') || (left === 'number' && right === 'money')) {
        return 'money';
      }
      return pushTypeIssue(
        issues,
        'type_mismatch',
        path,
        'money can be multiplied only by a number',
      );
    case 'div':
      if (bothNumber) return 'number';
      if (left === 'money' && right === 'number') return 'money';
      if (bothMoney) return 'number';
      return pushTypeIssue(
        issues,
        'type_mismatch',
        path,
        'division needs a number or same-currency money',
      );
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
export function validateRefFieldSource(
  refNumber: number,
  meta: FormulaRegistryMeta,
  path: string,
  issues: FormulaTypeIssue[],
  expectedEntity?: string,
): string | null {
  const refField = meta.byNumber.get(refNumber);
  if (!refField) {
    pushTypeIssue(
      issues,
      'attribute_deleted',
      path,
      `ref attribute ${refNumber} is deleted`,
      refNumber,
    );
    return null;
  }
  const targetEntity = REF_FIELD_ENTITY_MAP[refField.type];
  if (refField.multiple === true || !targetEntity) {
    pushTypeIssue(
      issues,
      'type_mismatch',
      path,
      `attribute ${refNumber} is not a single record reference`,
      refNumber,
    );
    return null;
  }
  if (expectedEntity !== undefined && targetEntity !== expectedEntity) {
    pushTypeIssue(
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

/** Функция рекурсивного вывода типа дочернего узла AST. */
type InferChildFn = (
  node: FormulaNode,
  meta: FormulaRegistryMeta,
  path: string,
  issues: FormulaTypeIssue[],
) => FormulaValueType | null;

/** Выводит тип вызова встроенной функции каталога и проверяет типы её аргументов. */
export function inferCallNode(
  node: Extract<FormulaNode, { kind: 'call' }>,
  meta: FormulaRegistryMeta,
  path: string,
  issues: FormulaTypeIssue[],
  inferChild: InferChildFn,
): FormulaValueType | null {
  const spec = FORMULA_FUNCTION_BY_ID.get(node.fn);
  if (!spec) {
    return pushTypeIssue(issues, 'type_mismatch', path, `unknown function ${node.fn}`);
  }
  if (node.args.length < spec.minArgs || node.args.length > spec.maxArgs) {
    return pushTypeIssue(issues, 'arity', path, `${node.fn} has wrong argument count`);
  }
  const types = node.args.map((arg, index) =>
    inferChild(arg, meta, `${path}.args.${index}`, issues),
  );
  if (node.fn === 'if') {
    const [condition = null, whenTrue = null, whenFalse = null] = types;
    if (!acceptsType('boolean', condition)) {
      pushTypeIssue(issues, 'type_mismatch', `${path}.args.0`, 'condition must be boolean');
    }
    if (whenTrue !== null && whenFalse !== null && whenTrue !== whenFalse) {
      return pushTypeIssue(
        issues,
        'type_mismatch',
        path,
        'branches of ЕСЛИ must have the same type',
      );
    }
    return whenTrue ?? whenFalse;
  }
  if (node.fn === 'contains') {
    const [container = null, needle = null] = types;
    // `СОДЕРЖИТ` (#1808 Р1): `(list, string|ref) → boolean` или `(string, string) → boolean`.
    if (container !== null && container !== 'list' && container !== 'string') {
      pushTypeIssue(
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
      pushTypeIssue(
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
    if (!acceptsType('number', first) && !acceptsType('date', first)) {
      pushTypeIssue(
        issues,
        'type_mismatch',
        `${path}.args.0`,
        `text expects number or date, got ${first}`,
      );
    }
    if (!acceptsType('string', fmt)) {
      pushTypeIssue(issues, 'type_mismatch', `${path}.args.1`, `text expects string, got ${fmt}`);
    }
    return 'string';
  }
  types.forEach((type, index) => {
    const expected = spec.args[Math.min(index, spec.args.length - 1)]!;
    if (!acceptsType(expected, type)) {
      pushTypeIssue(
        issues,
        'type_mismatch',
        `${path}.args.${index}`,
        `${node.fn} expects ${expected}, got ${type}`,
      );
    }
  });
  return spec.result === 'arg2' ? (types[1] ?? null) : spec.result;
}
