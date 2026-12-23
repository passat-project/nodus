import {
  checkFormulaShape,
  formulaFieldCompat,
  type CustomFieldType,
  type FormulaHostKind,
  type FormulaNode,
  type FormulaShapeIssue,
} from '@nodus/contracts';

import { extractDeps } from './deps.js';
import { inferType } from './infer-type.js';
import type {
  FormulaRegistryMeta,
  FormulaValidationIssue,
  FormulaValidationResult,
} from './types.js';

/**
 * Полная проверка формулы перед сохранением: форма (лимиты, матрица
 * источников, арность) + типы + совместимость с типом атрибута-ячейки
 * и запрет прямой самоссылки. `typeDefault` — формула типа/вида
 * (запрещены related/цепочка папок, Р6).
 */
function fromShape(issue: FormulaShapeIssue): FormulaValidationIssue {
  return { code: issue.code, path: issue.path, message: issue.message, blocking: true };
}

export function validateFormula(
  ast: FormulaNode,
  opts: {
    hostKind: FormulaHostKind;
    meta: FormulaRegistryMeta;
    /** Тип атрибута-ячейки: результат обязан к нему подходить. */
    targetFieldType?: CustomFieldType;
    /** Внутренний номер атрибута-цели для проверки прямой самоссылки. */
    targetFieldNumber?: number;
    /** Множественный режим атрибута-ячейки (`settings.multiple`, #1748). */
    targetFieldMultiple?: boolean;
    typeDefault?: boolean;
    /** Разрешён ли источник `current_user` (интерактивные окна/ветки/кнопки, #1808 Р2). */
    allowCurrentUser?: boolean;
  },
): FormulaValidationResult {
  const shape = checkFormulaShape(ast, opts.hostKind, {
    typeDefault: opts.typeDefault,
    allowCurrentUser: opts.allowCurrentUser,
  });
  if (shape.some((entry) => entry.code === 'ast_invalid')) {
    return { ok: false, issues: shape.map(fromShape), type: null };
  }
  const inferred = inferType(ast, opts.meta);
  const issues: FormulaValidationIssue[] = [
    ...shape.map(fromShape),
    ...inferred.issues.map((entry) => ({
      code: entry.code,
      path: entry.path,
      message: entry.message,
      ...(entry.number === undefined ? {} : { number: entry.number }),
      blocking: entry.code === 'type_mismatch' || entry.code === 'source_forbidden',
    })),
  ];
  if (
    opts.targetFieldNumber !== undefined &&
    opts.targetFieldNumber > 0 &&
    extractDeps(ast).some((dep) => dep.kind === 'value' && dep.number === opts.targetFieldNumber)
  ) {
    issues.push({
      code: 'cycle',
      path: '',
      number: opts.targetFieldNumber,
      message: 'Formula cannot reference itself',
      blocking: true,
    });
  }
  if (opts.targetFieldType && inferred.type !== null) {
    const allowed = formulaFieldCompat(opts.targetFieldType, opts.targetFieldMultiple);
    if (!allowed.includes(inferred.type)) {
      issues.push({
        code: 'type_mismatch',
        path: '',
        message: `result ${inferred.type} does not fit ${opts.targetFieldType}`,
        blocking: true,
      });
    }
  }
  return { ok: issues.every((entry) => !entry.blocking), issues, type: inferred.type };
}
