import {
  CUSTOM_FIELD_LIMITS,
  ErrorCode,
  NODE_LIMITS,
  SYSTEM_FIELD_IDS,
  type CustomFieldValues,
} from '@nodus/contracts';

import type { Prisma } from '../../generated/prisma/client.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import type { StepFieldValues } from '../../core/ports/workflow-step-target.port.js';
import type { RegistryFieldChange } from '../custom-fields/ports/custom-field-registry.port.js';
import type { FormulaCells } from '../custom-fields/ports/formula-cells.port.js';
import type { NumberTarget } from '../custom-fields/ports/number-host.port.js';
import type { ProjectNodeRow } from './project-nodes.repository.js';
import {
  childrenByParent,
  limitError,
  nodeDepth,
  parentOf,
  type TreeNodeLike,
} from './project-structure.tree.js';

/** Значения папки как карта контрактов (JSONB хранит только валидную форму). */
export function valuesOf(row: ProjectNodeRow): CustomFieldValues {
  return row.customFields as CustomFieldValues;
}

/** Текст значения в событии: `long_text` обрезается до 500 (канон ADR-0029,
 *  событие не носит многокилобайтные значения). */
export function eventValue(value: RegistryFieldChange['from']): RegistryFieldChange['from'] {
  if (typeof value !== 'string' || value.length <= CUSTOM_FIELD_LIMITS.eventText) return value;
  return value.slice(0, CUSTOM_FIELD_LIMITS.eventText);
}

/** Код папки из значений атрибутов (системный «Код», Р9 #631). */
export function nodeCodeOf(customFields: Prisma.InputJsonValue | undefined): string | null {
  if (customFields === null || typeof customFields !== 'object') return null;
  const value = (customFields as Record<string, unknown>)[SYSTEM_FIELD_IDS.nodeCode];
  return typeof value === 'string' && value !== '' ? value : null;
}

/** Место счётчика папки (#630): предки, проект, портфель, значения. */
export function nodeNumberTarget(
  project: { id: string; typeId: string; portfolioId: string | null; customFields: unknown },
  tree: readonly ProjectNodeRow[],
  parentId: string | null,
  kindId: string,
  values: Record<string, unknown>,
): NumberTarget {
  const byId = new Map(tree.map((node) => [node.id, node]));
  const chain: ProjectNodeRow[] = [];
  let current = parentId ? byId.get(parentId) : undefined;
  while (current) {
    chain.push(current);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  const projectValues =
    project.customFields !== null && typeof project.customFields === 'object'
      ? (project.customFields as Record<string, unknown>)
      : {};
  return {
    host: 'node',
    typeId: kindId,
    folders: chain.map((node) => ({ id: node.id, kindId: node.kindId })),
    projectId: project.id,
    portfolioId: project.portfolioId,
    projectTypeId: project.typeId,
    parentTaskId: null,
    sources: {
      self: values,
      project: projectValues,
      folders: chain.map((node) => ({
        kindId: node.kindId,
        values:
          node.customFields !== null && typeof node.customFields === 'object'
            ? (node.customFields as Record<string, unknown>)
            : {},
      })),
    },
  };
}

/** Срока и приоритета у проектов/папок нет — шаг с таким полем отвергается. */
export function assertNoDeadlinePriority(values: StepFieldValues, label: string): void {
  if (values.deadline === undefined && values.priority === undefined) return;
  throw new DomainException(ErrorCode.VALIDATION_FAILED, `${label} has no deadline/priority`);
}

/** Формульная ячейка шагом не пишется (#632/#660): та же 422 `FORMULA_CELL_LOCKED`. */
export async function assertStepCellsWritable(
  formulaCells: Pick<FormulaCells, 'lockedFieldIds'>,
  tx: TransactionClient,
  hostKind: 'project' | 'node',
  hostId: string,
  fieldIds: readonly string[],
): Promise<void> {
  const locked = await formulaCells.lockedFieldIds(tx, hostKind, hostId, fieldIds);
  if (locked.size === 0) return;
  throw new DomainException(
    ErrorCode.FORMULA_CELL_LOCKED,
    'Formula cell value is computed by its formula',
    { fields: [...locked] },
    422,
  );
}

/** Собирает payload события `project.node_updated` (усечение длинных строк по ADR-0029). */
export function buildNodeUpdatedPayload(input: {
  projectId: string;
  nodeId: string;
  fields: readonly string[];
  audience: readonly string[];
  patch: { name?: string; kindId?: string; customFields?: Prisma.InputJsonValue };
  changes: readonly RegistryFieldChange[];
}) {
  return {
    projectId: input.projectId,
    nodeId: input.nodeId,
    fields: [...input.fields],
    audience: [...input.audience],
    ...(input.patch.name !== undefined ? { name: input.patch.name } : {}),
    ...(input.changes.some((change) => change.fieldId === SYSTEM_FIELD_IDS.nodeCode)
      ? { code: nodeCodeOf(input.patch.customFields) }
      : {}),
    ...(input.patch.kindId !== undefined ? { kindId: input.patch.kindId } : {}),
    ...(input.changes.length > 0
      ? {
          customFieldChanges: input.changes.map((change) => ({
            fieldId: change.fieldId,
            from: eventValue(change.from),
            to: eventValue(change.to),
          })),
        }
      : {}),
  };
}

/** Применяет скалярные поля (`name`, `description`, `kindId`, `treeNodeId`) в патч обновления папки (#2068). */
export function applyScalarNodePatch(
  patch: {
    name?: string;
    description?: string;
    kindId?: string;
    treeNodeId?: string | null;
  },
  fields: string[],
  node: { description?: string | null },
  input: {
    name?: string;
    description?: string | null;
    kindId?: string;
    kindChanged: boolean;
    nextTreeNodeId?: string | null;
  },
): void {
  if (input.name !== undefined) {
    patch.name = input.name;
    fields.push('name');
  }
  if (input.description !== undefined) {
    const nextDescription = input.description ?? '';
    if (nextDescription !== (node.description ?? '')) {
      patch.description = nextDescription;
      fields.push('description');
    }
  }
  if (input.kindChanged && input.kindId) {
    patch.kindId = input.kindId;
    if (input.nextTreeNodeId !== undefined) patch.treeNodeId = input.nextTreeNodeId;
    fields.push('kindId');
  }
}

/** Проверяет лимиты пакетного создания папок и возвращает список соседей под родителем. */
export function assertCreateBatchLimits<T extends TreeNodeLike>(
  tree: readonly T[],
  parent: TreeNodeLike | null,
  batchSize: number,
): T[] {
  if (batchSize > NODE_LIMITS.nodesPerProject - tree.length) {
    throw limitError('nodes_per_project', NODE_LIMITS.nodesPerProject);
  }
  const siblings = (childrenByParent(tree).get(parent?.id ?? null) ?? []) as T[];
  if (siblings.length + batchSize > NODE_LIMITS.childrenPerParent) {
    throw limitError('children_per_parent', NODE_LIMITS.childrenPerParent);
  }
  const depth = parent ? nodeDepth(parentOf(tree), parent.id) + 1 : 1;
  if (depth > NODE_LIMITS.depth) throw limitError('depth', NODE_LIMITS.depth);
  return siblings;
}

/** Собирает значения атрибутов папки с наложенным патчем (без null-очисток) для расчёта номера. */
export function mergeValuesForNumberPlan(
  node: ProjectNodeRow,
  customFields: Record<string, unknown> | undefined,
): Record<string, unknown> {
  return {
    ...(valuesOf(node) as Record<string, unknown>),
    ...Object.fromEntries(Object.entries(customFields ?? {}).filter(([, value]) => value !== null)),
  };
}
