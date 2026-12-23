import {
  FORMULA_AGGREGATE_BY_ID,
  FORMULA_FUNCTION_BY_ID,
  FORMULA_LIMITS,
  FORMULA_RECORD_USER_ROLES,
  FORMULA_RELATED_MATRIX,
  FORMULA_SINGLE_VALUE_SOURCES,
  FORMULA_SOURCE_MATRIX,
  FORMULA_SYSTEM_FIELD_BY_KEY,
  FORMULA_TYPE_FORBIDDEN_SOURCES,
} from './formula-catalog.js';
import type { FormulaHostKind, FormulaNode, FormulaSource } from './formula.js';

/**
 * Хелперы обхода и структурной проверки AST формулы (`checkFormulaShape`).
 * Вынесено из `formula-validation.ts` (лимит строк, I5).
 */

/** Проблема формы формулы (до вычисления): код + путь узла + текст. */
export interface FormulaShapeIssue {
  code:
    | 'ast_invalid'
    | 'depth'
    | 'nodes'
    | 'sources'
    | 'literal_text'
    | 'arity'
    | 'source_forbidden'
    | 'selector_forbidden'
    | 'aggregate_field'
    | 'type_default_forbidden';
  /** Путь до узла (например `args.0.args.1`) — редактор подсвечивает плашку. */
  path: string;
  message: string;
}

/** Проверяет доступность источников сотрудника (`current_user` и `record_user`, #1808 Р2). */
function checkEmployeeSourceAccess(
  source: FormulaSource,
  hostKind: FormulaHostKind,
  allowCurrentUser: boolean,
  path: string,
  issues: FormulaShapeIssue[],
): void {
  if (source.kind === 'current_user' && !allowCurrentUser) {
    issues.push({
      code: 'source_forbidden',
      path,
      message: 'current_user is not allowed in this formula context',
    });
  }
  if (source.kind === 'record_user' && !FORMULA_RECORD_USER_ROLES[hostKind].includes(source.role)) {
    issues.push({
      code: 'source_forbidden',
      path,
      message: `record_user role ${source.role} is not available for ${hostKind}`,
    });
  }
}

/** Рекурсивно обходит узел формулы, проверяет ограничения глубины, источников, арности и агрегатов. */
export function walkFormulaShape(
  node: FormulaNode,
  path: string,
  depth: number,
  hostKind: FormulaHostKind,
  allowCurrentUser: boolean,
  issues: FormulaShapeIssue[],
  counters: { nodes: number; sources: number },
): void {
  counters.nodes += 1;
  if (depth > FORMULA_LIMITS.depth) {
    issues.push({
      code: 'depth',
      path,
      message: `formula nesting exceeds ${FORMULA_LIMITS.depth}`,
    });
    return;
  }
  switch (node.kind) {
    case 'literal':
      if (typeof node.value === 'string' && node.value.length > FORMULA_LIMITS.literalText) {
        issues.push({
          code: 'literal_text',
          path,
          message: `formula literal exceeds ${FORMULA_LIMITS.literalText} characters`,
        });
      }
      return;
    case 'field': {
      counters.sources += 1;
      if (!FORMULA_SINGLE_VALUE_SOURCES.includes(node.source.kind)) {
        issues.push({
          code: 'source_forbidden',
          path,
          message: `source ${node.source.kind} is multi-valued; use an aggregate`,
        });
        return;
      }
      const allowed = FORMULA_SOURCE_MATRIX[hostKind];
      if (!allowed.includes(node.source.kind)) {
        issues.push({
          code: 'source_forbidden',
          path,
          message: `source ${node.source.kind} is not available for ${hostKind}`,
        });
      }
      checkEmployeeSourceAccess(node.source, hostKind, allowCurrentUser, path, issues);
      if (node.source.kind === 'related') {
        const selectors = FORMULA_RELATED_MATRIX[hostKind];
        if (!selectors.includes(node.source.selector.kind)) {
          issues.push({
            code: 'selector_forbidden',
            path,
            message: `selector ${node.source.selector.kind} is not available for ${hostKind}`,
          });
        }
      }
      return;
    }
    case 'system': {
      counters.sources += 1;
      if (!FORMULA_SINGLE_VALUE_SOURCES.includes(node.source.kind)) {
        issues.push({
          code: 'source_forbidden',
          path,
          message: 'system field needs a single record',
        });
        return;
      }
      if (!FORMULA_SOURCE_MATRIX[hostKind].includes(node.source.kind)) {
        issues.push({
          code: 'source_forbidden',
          path,
          message: `source ${node.source.kind} is not available for ${hostKind}`,
        });
      }
      checkEmployeeSourceAccess(node.source, hostKind, allowCurrentUser, path, issues);
      if (!FORMULA_SYSTEM_FIELD_BY_KEY.has(`${node.entity}:${node.key}`)) {
        issues.push({
          code: 'ast_invalid',
          path,
          message: `unknown system field ${node.entity}:${node.key}`,
        });
      }
      /** Ожидаемая сущность системного поля для одиночного источника. */
      const expectedEntity: Partial<Record<string, string>> = {
        self: hostKind,
        parent_task: 'task',
        folder_nearest: 'node',
        project: 'project',
        current_user: 'employee',
        record_user: 'employee',
      };
      const expected = expectedEntity[node.source.kind];
      if (expected !== undefined && expected !== node.entity) {
        issues.push({
          code: 'source_forbidden',
          path,
          message: `system field ${node.entity} does not match source ${node.source.kind}`,
        });
      }
      if (node.source.kind === 'company') {
        issues.push({ code: 'source_forbidden', path, message: 'company has no system fields' });
      }
      return;
    }
    case 'op': {
      const arity = node.op === 'concat' ? { min: 2, max: 10 } : { min: 2, max: 2 };
      if (node.args.length < arity.min || node.args.length > arity.max) {
        issues.push({
          code: 'arity',
          path,
          message:
            node.op === 'concat'
              ? 'concatenation expects two to ten arguments'
              : 'operator expects two arguments',
        });
      }
      node.args.forEach((arg, index) =>
        walkFormulaShape(
          arg,
          `${path}.args.${index}`,
          depth + 1,
          hostKind,
          allowCurrentUser,
          issues,
          counters,
        ),
      );
      return;
    }
    case 'call': {
      const spec = FORMULA_FUNCTION_BY_ID.get(node.fn);
      if (!spec) {
        issues.push({ code: 'ast_invalid', path, message: `unknown function ${node.fn}` });
        return;
      }
      if (node.args.length < spec.minArgs || node.args.length > spec.maxArgs) {
        issues.push({
          code: 'arity',
          path,
          message: `${node.fn} expects ${spec.minArgs}..${spec.maxArgs} arguments`,
        });
      }
      node.args.forEach((arg, index) =>
        walkFormulaShape(
          arg,
          `${path}.args.${index}`,
          depth + 1,
          hostKind,
          allowCurrentUser,
          issues,
          counters,
        ),
      );
      return;
    }
    case 'aggregate': {
      counters.sources += 1;
      const spec = FORMULA_AGGREGATE_BY_ID.get(node.fn);
      if (!spec) {
        issues.push({ code: 'ast_invalid', path, message: `unknown aggregate ${node.fn}` });
        return;
      }
      if (spec.field === 'required' && node.field === undefined) {
        issues.push({ code: 'aggregate_field', path, message: `${node.fn} requires a field` });
      }
      if (spec.field === 'forbidden' && node.field !== undefined) {
        issues.push({ code: 'aggregate_field', path, message: `${node.fn} does not take a field` });
      }
      if (spec.filter === 'required' && node.filter === undefined) {
        issues.push({
          code: 'aggregate_field',
          path,
          message: `${node.fn} requires a condition`,
        });
      }
      if (node.from.kind === 'related') {
        const selectors = FORMULA_RELATED_MATRIX[hostKind];
        if (!selectors.includes(node.from.selector.kind)) {
          issues.push({
            code: 'selector_forbidden',
            path,
            message: `selector ${node.from.selector.kind} is not available for ${hostKind}`,
          });
        }
      }
      if (node.filter) {
        // Фильтр агрегата проверяется относительно сущности ВЫБОРКИ
        // (`node` для цепочки папок, `task` для связанных задач), а не хоста.
        const filterHostKind: FormulaHostKind = node.from.kind === 'folder_chain' ? 'node' : 'task';
        walkFormulaShape(
          node.filter,
          `${path}.filter`,
          depth + 1,
          filterHostKind,
          allowCurrentUser,
          issues,
          counters,
        );
      }
      return;
    }
    case 'registry_lookup': {
      counters.sources += 1;
      walkFormulaShape(
        node.lookup,
        `${path}.lookup`,
        depth + 1,
        hostKind,
        allowCurrentUser,
        issues,
        counters,
      );
      return;
    }
  }
}

/** Проверяет, содержит ли формула источники, запрещённые для формулы типа/вида. */
export function containsForbiddenTypeSource(node: FormulaNode): boolean {
  switch (node.kind) {
    case 'field':
    case 'system':
      return FORMULA_TYPE_FORBIDDEN_SOURCES.includes(node.source.kind);
    case 'op':
    case 'call':
      return node.args.some(containsForbiddenTypeSource);
    case 'aggregate':
      return (
        node.from.kind === 'related' ||
        node.from.kind === 'folder_chain' ||
        (node.filter ? containsForbiddenTypeSource(node.filter) : false)
      );
    default:
      return false;
  }
}
