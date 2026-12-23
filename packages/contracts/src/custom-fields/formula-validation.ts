import { FORMULA_LIMITS } from './formula-catalog.js';
import { formulaNodeSchema, type FormulaHostKind, type FormulaNode } from './formula.js';
import {
  containsForbiddenTypeSource,
  walkFormulaShape,
  type FormulaShapeIssue,
} from './formula-validation-helpers.js';

export type { FormulaShapeIssue };

/**
 * Структурная проверка формулы (одна для сервера и редактора): лимиты,
 * матрица источников, арность функций и агрегатов, форма литералов; плюс
 * сбор номеров атрибутов и человекочитаемая запись для превью/тестов.
 * Типы значений выводит движок (`@nodus/formula-engine`).
 */

/**
 * Структурная проверка формулы (одна для сервера и редактора): лимиты,
 * матрица источников, арность функций и агрегатов, форма литералов.
 * Типы значений проверяет движок (`inferType`), сохранение — сервер.
 */
export function checkFormulaShape(
  ast: unknown,
  hostKind: FormulaHostKind,
  opts: { typeDefault?: boolean; allowCurrentUser?: boolean } = {},
): FormulaShapeIssue[] {
  const parsed = formulaNodeSchema.safeParse(ast);
  if (!parsed.success) {
    return [{ code: 'ast_invalid', path: '', message: 'formula AST is invalid' }];
  }
  const issues: FormulaShapeIssue[] = [];
  const counters = { nodes: 0, sources: 0 };
  walkFormulaShape(parsed.data, '', 1, hostKind, opts.allowCurrentUser === true, issues, counters);
  if (counters.nodes > FORMULA_LIMITS.nodes) {
    issues.push({
      code: 'nodes',
      path: '',
      message: `formula has more than ${FORMULA_LIMITS.nodes} nodes`,
    });
  }
  if (counters.sources > FORMULA_LIMITS.sources) {
    issues.push({
      code: 'sources',
      path: '',
      message: `formula has more than ${FORMULA_LIMITS.sources} sources`,
    });
  }
  if (opts.typeDefault && containsForbiddenTypeSource(parsed.data)) {
    issues.push({
      code: 'type_default_forbidden',
      path: '',
      message: 'related and folder chain sources are not allowed in type formulas',
    });
  }
  return issues;
}

/** Все номера атрибутов, на которые ссылается формула (плашки, уборка,
 *  usage-агрегат «в формулах»). */
export function formulaAttributeNumbers(ast: FormulaNode): number[] {
  const numbers = new Set<number>();
  const visit = (node: FormulaNode): void => {
    switch (node.kind) {
      case 'field':
        numbers.add(node.number);
        if (node.source.kind === 'ref_field') numbers.add(node.source.field);
        return;
      case 'system':
        if (node.source.kind === 'ref_field') numbers.add(node.source.field);
        return;
      case 'op':
      case 'call':
        node.args.forEach(visit);
        return;
      case 'aggregate':
        if (node.field !== undefined) numbers.add(node.field);
        if (node.filter) visit(node.filter);
        return;
      case 'registry_lookup':
        visit(node.lookup);
        numbers.add(node.matchAttr);
        if (node.upperAttr !== undefined) numbers.add(node.upperAttr);
        numbers.add(node.returnAttr);
        return;
      default:
        return;
    }
  };
  visit(ast);
  return [...numbers].sort((a, b) => a - b);
}

/** Все уникальные `registryId`, упоминаемые в узлах `registry_lookup` формулы. */
export function formulaRegistryIds(ast: FormulaNode): string[] {
  const ids = new Set<string>();
  const visit = (node: FormulaNode): void => {
    switch (node.kind) {
      case 'op':
      case 'call':
        node.args.forEach(visit);
        return;
      case 'aggregate':
        if (node.filter) visit(node.filter);
        return;
      case 'registry_lookup':
        ids.add(node.registryId);
        visit(node.lookup);
        return;
      default:
        return;
    }
  };
  visit(ast);
  return [...ids];
}
