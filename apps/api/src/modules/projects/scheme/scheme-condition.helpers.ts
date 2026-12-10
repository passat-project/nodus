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

/** Оценивает один предикат `ConditionPredicate` по значениям полей (fail-closed для неподдерживаемых `kind`). */
function evalPredicate(
  rule: ConditionPredicate,
  values: Readonly<Record<string, unknown>>,
): boolean {
  if (rule.kind !== 'field') return false;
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

/** Оценивает узел AST формулы по локальным значениям записи (fail-closed для неподдерживаемых узлов). */
function evalFormulaNode(
  node: FormulaNode,
  values: Readonly<Record<string, unknown>>,
  fieldIdByNumber?: ReadonlyMap<number, string>,
  depth = 0,
): unknown {
  if (depth > 24) return false;
  if (node.kind === 'literal') return node.value;
  if (node.kind === 'field') {
    const fieldId = fieldIdByNumber?.get(node.number);
    return fieldId ? values[fieldId] : undefined;
  }
  if (node.kind === 'system') {
    return values[node.key];
  }
  if (node.kind === 'call') {
    const fn = node.fn.toLowerCase();
    if (fn === 'not' && node.args.length > 0) {
      return !evalFormulaNode(node.args[0]!, values, fieldIdByNumber, depth + 1);
    }
    if (fn === 'and') {
      return node.args.every((a) =>
        Boolean(evalFormulaNode(a, values, fieldIdByNumber, depth + 1)),
      );
    }
    if (fn === 'or') {
      return node.args.some((a) => Boolean(evalFormulaNode(a, values, fieldIdByNumber, depth + 1)));
    }
    if (fn === 'if' && node.args.length >= 2) {
      return evalFormulaNode(node.args[0]!, values, fieldIdByNumber, depth + 1)
        ? evalFormulaNode(node.args[1]!, values, fieldIdByNumber, depth + 1)
        : node.args[2]
          ? evalFormulaNode(node.args[2], values, fieldIdByNumber, depth + 1)
          : false;
    }
    if (fn === 'is_empty' && node.args.length > 0) {
      return !isCustomFieldValueFilled(
        evalFormulaNode(node.args[0]!, values, fieldIdByNumber, depth + 1),
      );
    }
    if (fn === 'coalesce') {
      for (const arg of node.args) {
        const val = evalFormulaNode(arg, values, fieldIdByNumber, depth + 1);
        if (isCustomFieldValueFilled(val)) return val;
      }
      return null;
    }
    return false;
  }
  if (node.kind === 'op' && node.args.length >= 2) {
    const evaluated = node.args.map((arg) =>
      evalFormulaNode(arg, values, fieldIdByNumber, depth + 1),
    );
    const l = evaluated[0];
    const r = evaluated[1];
    if (node.op === 'concat') {
      return evaluated.map((v) => (v == null ? '' : String(v))).join('');
    }
    if (node.op === 'add' || node.op === 'sub' || node.op === 'mul' || node.op === 'div') {
      const nums = evaluated.map((v) => comparableScalar(v));
      if (nums.some((v) => typeof v !== 'number' || Number.isNaN(v))) return null;
      const list = nums as number[];
      if (node.op === 'add') return list.reduce((acc, n) => acc + n, 0);
      if (node.op === 'sub') return list[0]! - list[1]!;
      if (node.op === 'mul') return list.reduce((acc, n) => acc * n, 1);
      return list[1] === 0 ? null : list[0]! / list[1]!;
    }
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

/** Сравнивает значение поля с ожидаемым (включая массивы и скаляры/деньги). */
function matchesEqual(raw: unknown, expected: unknown): boolean {
  if (raw === expected) return true;
  if (Array.isArray(raw)) return raw.includes(expected);
  const a = comparableScalar(raw);
  const b = comparableScalar(expected);
  if (a !== null && b !== null) return a === b;
  return false;
}
