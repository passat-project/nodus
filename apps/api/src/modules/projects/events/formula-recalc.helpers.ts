import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import type { ProjectFormulaRecalcService } from '../project-formula-recalc.service.js';

/** Номера атрибутов и максимальная глубина источника из ключей `cf.<uuid>` события хоста. */
export async function numbersOfFormulaFields(
  cells: FormulaCells,
  hostKind: 'project' | 'node',
  hostId: string,
  fieldIds: readonly string[],
  tx: TransactionClient,
): Promise<{ numbers: number[]; depth: number }> {
  const numbers: number[] = [];
  let depth = 0;
  for (const fieldId of fieldIds) {
    const number = await cells.numberByDefinitionId(fieldId, tx);
    if (number === null) continue;
    numbers.push(number);
    const cellDepth = await cells.depthOf(hostKind, hostId, fieldId, tx);
    if (cellDepth !== null) depth = Math.max(depth, cellDepth);
  }
  return { numbers, depth };
}

/** Ключи `cf.<uuid>` из списка изменённых полей события (канон ADR-0029). */
export function changedFormulaFieldIds(fields: readonly string[]): string[] {
  return fields
    .filter((field) => field.startsWith('cf.'))
    .map((field) => field.slice('cf.'.length));
}

/** Вычисляет флаг пересчёта только зависимых собственных формул по полям и флагу `formulaWrite`. */
export function isOnlyDependentOwnRecalc(
  fields: readonly string[],
  formulaWrite?: boolean,
): boolean {
  const onlyCustomFields = fields.length > 0 && fields.every((f) => f.startsWith('cf.'));
  return formulaWrite === true || onlyCustomFields;
}

/** Пересчитывает зависимые папки проекта с ключом `system:project:<projectId>`. */
export async function recalcProjectSystemDependentNodes(
  cells: FormulaCells,
  formulas: ProjectFormulaRecalcService,
  tx: TransactionClient,
  actorId: string | null,
  projectId: string,
  depth: number,
): Promise<void> {
  const systemRefs = await cells.dependentCellsByDepKey(`system:project:${projectId}`, tx);
  const nodes = [
    ...new Set(systemRefs.filter((cell) => cell.hostKind === 'node').map((c) => c.hostId)),
  ];
  if (nodes.length > 0) {
    await formulas.recalcNodes(tx, actorId, projectId, nodes, depth);
  }
}

/** Пересчитывает зависимые хосты (`system:node:<nodeId>`) и возвращает внешние проекты для отдельной tx. */
export async function recalcNodeSystemDependents(
  cells: FormulaCells,
  formulas: ProjectFormulaRecalcService,
  tx: TransactionClient,
  actorId: string | null,
  projectId: string,
  nodeId: string,
  depth: number,
): Promise<string[]> {
  const systemRefs = await cells.dependentCellsByDepKey(`system:node:${nodeId}`, tx);
  const projects = [
    ...new Set(systemRefs.filter((cell) => cell.hostKind === 'project').map((c) => c.hostId)),
  ].sort();
  const nodes = [
    ...new Set(
      systemRefs
        .filter((cell) => cell.hostKind === 'node' && cell.hostId !== nodeId)
        .map((cell) => cell.hostId),
    ),
  ].sort();
  const sameProjectOnly = projects.every((pid) => pid === projectId);
  if (sameProjectOnly) {
    for (const hostProjectId of projects) {
      await formulas.recalcProjectCells(tx, actorId, hostProjectId, [], depth);
    }
  }
  if (nodes.length > 0) {
    await formulas.recalcNodes(tx, actorId, projectId, nodes, depth);
  }
  return sameProjectOnly ? [] : projects;
}

/** Очищает ячейки удалённой папки и пересчитывает структуру, зависимые папки и проект. */
export async function recalcAfterNodeDeleted(
  cells: FormulaCells,
  formulas: ProjectFormulaRecalcService,
  tx: TransactionClient,
  actorId: string | null,
  projectId: string,
  nodeId: string,
  parentId: string | null | undefined,
): Promise<void> {
  await cells.cleanupHost(tx, 'node', nodeId);
  const roots = parentId ? [parentId] : [];
  await formulas.recalcStructure(tx, actorId, projectId, roots, 1);
  const refs = [
    ...(await cells.dependentCellsByDepPrefix(`v:node:${nodeId}:`, tx)),
    ...(await cells.dependentCellsByDepKey(`system:node:${nodeId}`, tx)),
  ];
  const dependents = [
    ...new Set(
      refs
        .filter((cell) => cell.hostKind === 'node' && cell.hostId !== nodeId)
        .map((cell) => cell.hostId),
    ),
  ];
  if (dependents.length > 0) {
    await formulas.recalcNodes(tx, actorId, projectId, dependents, 1);
  }
  await formulas.recalcProjectCells(tx, actorId, projectId, [], 1);
}
