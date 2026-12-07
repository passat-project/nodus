import {
  customFieldIdOfKey,
  readCustomFieldValue,
  type CustomFieldDefinition,
  type CustomFieldValue,
  type FolderIndicatorValue,
  type MoneyValue,
} from '@nodus/contracts';

import type {
  FolderFieldDefs,
  FolderPredicateRow,
} from '../../workflows/ports/folder-workflow-bridge.port.js';

/** Агрегация `sum`/`min`/`max` по системному числовому полю задачи (`spentMinutes` / `plannedMinutes`, #557). */
export function evalSystemNumericAggregate(
  fn: 'sum' | 'min' | 'max',
  field: 'spentMinutes' | 'plannedMinutes',
  tasks: readonly { spentMinutes?: number | null; plannedMinutes?: number | null }[],
): FolderIndicatorValue {
  const nums = tasks
    .map((task) => task[field])
    .filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
  if (nums.length === 0) return { kind: 'summary_number', v: fn === 'sum' ? 0 : null, total: 0 };
  const result =
    fn === 'sum'
      ? nums.reduce((acc, n) => acc + n, 0)
      : fn === 'min'
        ? Math.min(...nums)
        : Math.max(...nums);
  return { kind: 'summary_number', v: result, total: nums.length };
}

/** Агрегация `sum`/`min`/`max` по атрибуту задач или строк реестра папки (#865). */
export function evalFieldAggregate(
  fn: 'sum' | 'min' | 'max',
  fieldKey: string,
  rows: readonly FolderPredicateRow[],
  defs: FolderFieldDefs,
): FolderIndicatorValue {
  const fieldId = customFieldIdOfKey(fieldKey);
  const fieldDef = fieldId ? defs.get(fieldId) : undefined;
  if (!fieldId || !fieldDef) {
    return fn === 'sum' ? { kind: 'summary_number', v: null } : { kind: 'summary_value', v: null };
  }
  const values = rows
    .map((row) => extractFieldValue(row.values[fieldId], fieldDef))
    .filter((val): val is CustomFieldValue => val !== null);

  if (values.length === 0) {
    return fieldDef.type === 'number' || fieldDef.type === 'duration'
      ? { kind: 'summary_number', v: null }
      : { kind: 'summary_value', v: null };
  }

  if (fieldDef.type === 'number' || fieldDef.type === 'duration') {
    const nums = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    if (nums.length === 0) return { kind: 'summary_number', v: null };
    const result =
      fn === 'sum'
        ? nums.reduce((acc, n) => acc + n, 0)
        : fn === 'min'
          ? Math.min(...nums)
          : Math.max(...nums);
    return { kind: 'summary_number', v: result, total: nums.length };
  }

  if (fieldDef.type === 'money') {
    const monies = values.filter(isMoney);
    if (monies.length === 0) return { kind: 'summary_value', v: null };
    const currencyId = monies[0]!.currencyId;
    if (monies.some((m) => m.currencyId !== currencyId)) {
      return { kind: 'summary_value', v: null };
    }
    const amounts = monies.map((m) => m.amount);
    const amount =
      fn === 'sum'
        ? amounts.reduce((acc, n) => acc + n, 0)
        : fn === 'min'
          ? Math.min(...amounts)
          : Math.max(...amounts);
    return { kind: 'summary_value', v: { amount, currencyId } };
  }

  if (fn === 'sum') return { kind: 'summary_value', v: null };
  const strings = values.filter((v): v is string => typeof v === 'string' && v.length > 0);
  if (strings.length === 0) return { kind: 'summary_value', v: null };
  const sorted = [...strings].sort((a, b) => a.localeCompare(b));
  return { kind: 'summary_value', v: fn === 'min' ? sorted[0]! : sorted[sorted.length - 1]! };
}

/** Извлечь типизированное значение пользовательского атрибута из JSON-карты. */
export function extractFieldValue(
  raw: unknown,
  def: Pick<CustomFieldDefinition, 'id' | 'type' | 'settings'> | undefined,
): CustomFieldValue | null {
  if (raw === undefined || raw === null) return null;
  if (!def) {
    if (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean') return raw;
    return null;
  }
  const parsed = readCustomFieldValue(def, raw);
  return parsed ?? null;
}

/** Проверить, является ли значение денежным объектом `{ amount, currencyId }`. */
function isMoney(value: unknown): value is MoneyValue {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    typeof (value as MoneyValue).amount === 'number' &&
    typeof (value as MoneyValue).currencyId === 'string'
  );
}
