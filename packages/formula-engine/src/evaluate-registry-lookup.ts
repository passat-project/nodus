import type { FormulaRegistryLookup } from '@nodus/contracts';

import type { EvaluationBudget } from './evaluate-budget.js';
import { isMoney } from './runtime.js';
import type { FormulaRecord, FormulaResolver, FormulaValue } from './types.js';

/** Проверяет совместимость валют, если оба сравниваемых значения — деньги (аудит BIZ-11). */
function hasDifferentCurrencies(a: FormulaValue, b: FormulaValue): boolean {
  return isMoney(a) && isMoney(b) && a.currencyId !== b.currencyId;
}

/** Приводит значение к числу (число или сумма денег), если возможно. */
function asNumeric(value: FormulaValue | undefined): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value && typeof value === 'object' && !Array.isArray(value) && 'amount' in value) {
    return typeof value.amount === 'number' && Number.isFinite(value.amount) ? value.amount : null;
  }
  return null;
}

/** Сравнивает два скалярных значения на равенство (с учётом регистронезависимости строк и валют). */
function valuesEqual(a: FormulaValue | undefined, b: FormulaValue | undefined): boolean {
  if (a === null || a === undefined || b === null || b === undefined) return false;
  if (hasDifferentCurrencies(a, b)) return false;
  const numA = asNumeric(a);
  const numB = asNumeric(b);
  if (numA !== null && numB !== null) return numA === numB;
  if (typeof a === 'string' && typeof b === 'string') {
    return a.trim().toLowerCase() === b.trim().toLowerCase();
  }
  return a === b;
}

/** Сравнивает два значения на порядок (числа, деньги в одной валюте или ISO-даты/строки). */
function compareOrdered(a: FormulaValue | undefined, b: FormulaValue | undefined): number | null {
  if (a === null || a === undefined || b === null || b === undefined) return null;
  if (hasDifferentCurrencies(a, b)) return null;
  const numA = asNumeric(a);
  const numB = asNumeric(b);
  if (numA !== null && numB !== null) return numA - numB;
  if (typeof a === 'string' && typeof b === 'string') {
    return a < b ? -1 : a > b ? 1 : 0;
  }
  return null;
}

/**
 * Вычисление узла `registry_lookup` (ВПР по реестру, #636):
 * - `exact` — находит последнюю видимую строку, где `matchAttr == key`;
 * - `interval` — если задан `upperAttr`, находит строку, где `matchAttr <= key <= upperAttr`;
 *   иначе находит строку с наибольшим `matchAttr <= key` (как `VLOOKUP(..., TRUE)`).
 * Если ключ пуст или совпадение не найдено — возвращает `null` без ошибки.
 */
export function evaluateRegistryLookup(
  node: FormulaRegistryLookup,
  key: FormulaValue,
  resolver: FormulaResolver,
  budget?: EvaluationBudget,
): FormulaValue {
  if (key === null || key === undefined) return null;
  const rows: readonly FormulaRecord[] =
    resolver.selectRegistry?.(node.registryId, node.scope ?? 'all') ?? [];
  if (rows.length === 0) return null;

  if (node.mode === 'exact') {
    // Берём самую свежую подходящую строку (rows упорядочены по возрастанию createdAt).
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      budget?.consume();
      const row = rows[i]!;
      if (valuesEqual(row.value(node.matchAttr), key)) {
        const result = row.value(node.returnAttr);
        return result === undefined ? null : result;
      }
    }
    return null;
  }

  if (node.upperAttr !== undefined) {
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      budget?.consume();
      const row = rows[i]!;
      const lowCmp = compareOrdered(key, row.value(node.matchAttr));
      const upperValue = row.value(node.upperAttr);
      // Пустая верхняя граница в таблице тарифов означает открытый интервал «от X и выше» (+∞, BIZ-11).
      const highCmp =
        upperValue === null || upperValue === undefined ? -1 : compareOrdered(key, upperValue);
      if (lowCmp !== null && lowCmp >= 0 && highCmp !== null && highCmp <= 0) {
        const result = row.value(node.returnAttr);
        return result === undefined ? null : result;
      }
    }
    return null;
  }

  // Интервальный поиск по нижней границе: наибольший порог `matchAttr <= key`.
  let bestRow: FormulaRecord | null = null;
  let bestBound: FormulaValue | undefined;
  for (const row of rows) {
    budget?.consume();
    const bound = row.value(node.matchAttr);
    const cmp = compareOrdered(key, bound);
    if (cmp === null || cmp < 0) continue;
    if (bestRow === null) {
      bestRow = row;
      bestBound = bound;
      continue;
    }
    const better = compareOrdered(bound, bestBound);
    if (better !== null && better >= 0) {
      bestRow = row;
      bestBound = bound;
    }
  }
  if (!bestRow) return null;
  const result = bestRow.value(node.returnAttr);
  return result === undefined ? null : result;
}
