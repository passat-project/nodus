import type { CustomFieldType } from '@nodus/contracts';
import { FORMULA_LIMITS } from '@nodus/contracts';
import type { FormulaNode } from '@nodus/contracts';

import type { FormulaComputation } from '../ports/formula-cells.port.js';
import type { FormulaEngine } from '../ports/formula-engine.port.js';
import type { FormulaContext } from './formula-context.service.js';
import type { FormulaRegistrySnapshot } from './formula-meta.service.js';
import type { FormulaValuesService } from './formula-values.service.js';

/** Проверяет, является ли ненулевой результат формулы грамматически пустым значением слота
 *  (ЛОЖЬ для `bool` или пустая/пробельная строка для `text`/`long_text`/`link`), а не `type_mismatch` (#1919). */
export function isEmptyMaterializedResult(type: CustomFieldType, value: unknown): boolean {
  if (type === 'bool' && value === false) return true;
  return (
    (type === 'text' || type === 'long_text' || type === 'link') &&
    typeof value === 'string' &&
    value.trim() === ''
  );
}

/** Вычисление формулы ячейки с материализацией значения (#632, Р13):
 *  ошибка ячейки важнее значения — протухшее число не показывается живым. */
export async function computeFormula(args: {
  ast: FormulaNode;
  context: FormulaContext;
  snapshot: FormulaRegistrySnapshot;
  fieldId: string;
  engine: FormulaEngine;
  values: FormulaValuesService;
}): Promise<FormulaComputation> {
  const { ast, context, snapshot, fieldId, engine, values } = args;
  const evaluation = engine.evaluate(ast, context.resolver);
  if (context.overflowed) {
    return {
      value: null,
      error: {
        code: 'selection_limit',
        message: `aggregate selection exceeds ${FORMULA_LIMITS.selection} records`,
      },
    };
  }
  if (evaluation.error) return { value: null, error: evaluation.error };
  const definition = snapshot.byId.get(fieldId);
  if (!definition) return { value: null, error: null };
  const materialized = await values.materialize(
    {
      type: definition.type as CustomFieldType,
      settings: (definition.settings ?? {}) as never,
    },
    evaluation.value,
  );
  if (materialized === null && evaluation.value !== null) {
    // Грамматически пустой результат (`false` в `bool` или пустая склейка текста) —
    // честная пустая ячейка без красного бейджа `type_mismatch` (#1919).
    if (isEmptyMaterializedResult(definition.type as CustomFieldType, evaluation.value)) {
      return { value: null, error: null };
    }
    return {
      value: null,
      error: {
        code: 'type_mismatch',
        message: `formula result does not fit ${definition.type}`,
      },
    };
  }
  return { value: materialized, error: null };
}
