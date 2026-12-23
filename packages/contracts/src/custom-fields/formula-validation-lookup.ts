import { FORMULA_SOURCE_MATRIX, FORMULA_TYPE_FORBIDDEN_SOURCES } from './formula-catalog.js';
import type { FormulaHostKind, FormulaNode, FormulaRegistryLookup } from './formula.js';
import type { FormulaShapeIssue } from './formula-validation-helpers.js';

/** Проверяет структурные ограничения узла ВПР (`registry_lookup`): `scope` и `upperAttr`. */
export function validateRegistryLookupShape(
  node: FormulaRegistryLookup,
  path: string,
  hostKind: FormulaHostKind,
  issues: FormulaShapeIssue[],
): void {
  // Рамка `project` поддерживается на самом проекте (`self`), письмах (`projectId`)
  // и всех хостах с источником `project` в матрице (`task`, `node`, `registry_row`).
  const supportsProjectScope =
    hostKind === 'project' ||
    hostKind === 'letter' ||
    FORMULA_SOURCE_MATRIX[hostKind].includes('project');
  if (node.scope === 'project' && !supportsProjectScope) {
    issues.push({
      code: 'source_forbidden',
      path,
      message: `registry_lookup scope project is not available for ${hostKind}`,
    });
  }
  if (node.scope === 'folder' && !FORMULA_SOURCE_MATRIX[hostKind].includes('folder_nearest')) {
    issues.push({
      code: 'source_forbidden',
      path,
      message: `registry_lookup scope folder is not available for ${hostKind}`,
    });
  }
  if (node.mode === 'interval' && node.upperAttr === undefined) {
    issues.push({
      code: 'ast_invalid',
      path,
      message: 'interval registry_lookup requires upperAttr',
    });
  }
  if (node.mode === 'exact' && node.upperAttr !== undefined) {
    issues.push({
      code: 'ast_invalid',
      path,
      message: 'exact registry_lookup must not specify upperAttr',
    });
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
    case 'registry_lookup':
      return containsForbiddenTypeSource(node.lookup);
    default:
      return false;
  }
}
