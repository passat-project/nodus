import {
  customFieldIdOfKey,
  isCustomFieldValueFilled,
  type ConditionPredicate,
  type FormulaNode,
  type StepCondition,
} from '@nodus/contracts';

/**
 * Чистый вычислитель условий включения областей/карточек и фильтров связей схемы (#38 п.7, п.11):
 * оценивает `StepCondition` (`records` по предикатам `where` или `formula` по AST)
 * на карте значений полей записи (атрибуты `cf.<uuid>` и системные ключи).
 * Без обращений к БД — подходит и для превью, и для транзакционного движка схемы.
 */
export function evaluateSchemeCondition(
  condition: StepCondition | null | undefined,
  values: Readonly<Record<string, unknown>>,
  fieldIdByNumber?: ReadonlyMap<number, string>,
): boolean {
  if (!condition) return true;
  if (condition.kind === 'formula') {
    return Boolean(evalFormulaNode(condition.formula, values, fieldIdByNumber));
  }
  const where = condition.query.where;
  if (where.length === 0) return condition.query.quantifier !== 'none';
  const matched = where.every((rule) => evalPredicate(rule, values));
  return condition.query.quantifier === 'none' ? !matched : matched;
}

/** Читает значение поля по ключу `cf.<uuid>` или системному имени. */
function readFieldValue(values: Readonly<Record<string, unknown>>, fieldKey: string): unknown {
  const cfId = customFieldIdOfKey(fieldKey);
  if (cfId) return values[cfId];
  return values[fieldKey];
}

/** Извлекает скаляр для числовых/денежных/строковых сравнений. */
function comparableScalar(value: unknown): string | number | boolean | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'object' && 'amount' in (value as Record<string, unknown>)) {
    const amount = (value as { amount?: unknown }).amount;
    return typeof amount === 'number' ? amount : null;
  }
  return null;
}

/** Оценивает один предикат `ConditionPredicate` по значениям полей. */
function evalPredicate(
  rule: ConditionPredicate,
  values: Readonly<Record<string, unknown>>,
): boolean {
  if (rule.kind !== 'field') return true;
  const raw = readFieldValue(values, rule.field);
  switch (rule.op) {
    case 'not_filled':
      return !isCustomFieldValueFilled(raw);
    case 'filled':
      return isCustomFieldValueFilled(raw);
    case 'eq':
      return matchesEqual(raw, rule.value);
    case 'ne':
      return !matchesEqual(raw, rule.value);
    case 'in_any': {
      const list = Array.isArray(rule.value) ? rule.value : [rule.value];
      if (Array.isArray(raw)) return raw.some((item) => list.some((v) => matchesEqual(item, v)));
      return list.some((v) => matchesEqual(raw, v));
    }
    case 'contains': {
      if (typeof raw === 'string' && typeof rule.value === 'string') {
        return raw.toLowerCase().includes(rule.value.toLowerCase());
      }
      if (Array.isArray(raw)) return raw.some((item) => matchesEqual(item, rule.value));
      return false;
    }
    case 'not_contains': {
      if (typeof raw === 'string' && typeof rule.value === 'string') {
        return !raw.toLowerCase().includes(rule.value.toLowerCase());
      }
      if (Array.isArray(raw)) return !raw.some((item) => matchesEqual(item, rule.value));
      return true;
    }
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      const a = comparableScalar(raw);
      const b = comparableScalar(rule.value);
      if (a === null || b === null) return false;
      if (typeof a === 'number' && typeof b === 'number') {
        return rule.op === 'gt'
          ? a > b
          : rule.op === 'gte'
            ? a >= b
            : rule.op === 'lt'
              ? a < b
              : a <= b;
      }
      const sa = String(a);
      const sb = String(b);
      return rule.op === 'gt'
        ? sa > sb
        : rule.op === 'gte'
          ? sa >= sb
          : rule.op === 'lt'
            ? sa < sb
            : sa <= sb;
    }
  }
}

/** Оценивает логический узел AST формулы по локальным значениям записи (fail-closed для неизвестных узлов). */
function evalFormulaNode(
  node: FormulaNode,
  values: Readonly<Record<string, unknown>>,
  fieldIdByNumber?: ReadonlyMap<number, string>,
): unknown {
  if (node.kind === 'literal') return node.value;
  if (node.kind === 'field') {
    const fieldId = fieldIdByNumber?.get(node.number);
    return fieldId ? values[fieldId] : undefined;
  }
  if (node.kind === 'call') {
    const fn = node.fn.toLowerCase();
    if (fn === 'not' && node.args.length > 0) {
      return !evalFormulaNode(node.args[0]!, values, fieldIdByNumber);
    }
    if (fn === 'and') {
      return node.args.every((a) => Boolean(evalFormulaNode(a, values, fieldIdByNumber)));
    }
    if (fn === 'or') {
      return node.args.some((a) => Boolean(evalFormulaNode(a, values, fieldIdByNumber)));
    }
    if (fn === 'if' && node.args.length >= 2) {
      return evalFormulaNode(node.args[0]!, values, fieldIdByNumber)
        ? evalFormulaNode(node.args[1]!, values, fieldIdByNumber)
        : node.args[2]
          ? evalFormulaNode(node.args[2], values, fieldIdByNumber)
          : false;
    }
    return false;
  }
  if (node.kind === 'op' && node.args.length >= 2) {
    const l = evalFormulaNode(node.args[0]!, values, fieldIdByNumber);
    const r = evalFormulaNode(node.args[1]!, values, fieldIdByNumber);
    if (node.op === 'eq') return matchesEqual(l, r);
    if (node.op === 'ne') return !matchesEqual(l, r);
    const a = comparableScalar(l);
    const b = comparableScalar(r);
    if (a === null || b === null) return false;
    if (typeof a === 'number' && typeof b === 'number') {
      return node.op === 'gt'
        ? a > b
        : node.op === 'ge'
          ? a >= b
          : node.op === 'lt'
            ? a < b
            : node.op === 'le'
              ? a <= b
              : false;
    }
    const sa = String(a);
    const sb = String(b);
    return node.op === 'gt'
      ? sa > sb
      : node.op === 'ge'
        ? sa >= sb
        : node.op === 'lt'
          ? sa < sb
          : node.op === 'le'
            ? sa <= sb
            : false;
  }
  return false;
}

function matchesEqual(raw: unknown, expected: unknown): boolean {
  if (raw === expected) return true;
  if (Array.isArray(raw)) return raw.includes(expected);
  const a = comparableScalar(raw);
  const b = comparableScalar(expected);
  if (a !== null && b !== null) return a === b;
  return false;
}
