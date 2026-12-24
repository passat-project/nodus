import type { PinoLogger } from 'nestjs-pino';
import type { CustomFieldValue } from '@nodus/contracts';

import { isTransientPgError, withSavepoint } from '../../core/database/savepoint.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';
import type {
  FormulaCellRef,
  FormulaRecalcOutcome,
} from '../custom-fields/ports/formula-cells.port.js';
import type { ProjectFormulaEvents } from './project-formula-events.js';
import type { ProjectNodesRepository } from './project-nodes.repository.js';
import type { ProjectValuesWriter } from './project-values.writer.js';
import { childrenByParent } from './project-structure.tree.js';

/** Уникальные ячейки формул (зависимые и свои могут пересекаться). */
export function dedupeFormulaCells(refs: readonly FormulaCellRef[]): FormulaCellRef[] {
  const seen = new Set<string>();
  const result: FormulaCellRef[] = [];
  for (const ref of refs) {
    if (seen.has(ref.cellId)) continue;
    seen.add(ref.cellId);
    result.push(ref);
  }
  return result;
}

/** Пакет изменившихся значений и ошибок одного хоста (`project` или `node`). */
export interface ProjectHostWriteBucket {
  hostKind: 'project' | 'node';
  hostId: string;
  /** Фактический `projectId` целевого хоста (для `project` равен `hostId`). */
  targetProjectId: string;
  patch: Record<string, CustomFieldValue | null>;
  changed: readonly { fieldId: string; value: CustomFieldValue | null }[];
}

/**
 * Записывает батч формульных значений хоста (`project` или `node`) в одном `SAVEPOINT`;
 * при сбое пачки из ≥2 полей откатывается к поштучной записи под отдельными `SAVEPOINT`.
 * Транзиентные PG-ошибки (`40P01`/`55P03`/`P2028`/`57014` и др.) пробрасываются наверх.
 */
export async function writeProjectHostBucket(
  writer: ProjectValuesWriter,
  logger: Pick<PinoLogger, 'debug'> | undefined,
  tx: TransactionClient,
  actorId: string | null,
  bucket: ProjectHostWriteBucket,
  opts?: { includeActor?: boolean; formulaWrite?: boolean; formulaDepth?: number },
): Promise<Set<string>> {
  const failed = new Set<string>();
  if (bucket.changed.length === 0) return failed;
  const targetProjectId = bucket.hostKind === 'project' ? bucket.hostId : bucket.targetProjectId;
  const includeActor = opts?.includeActor === true;
  const formulaOpts = {
    ...(opts?.formulaWrite !== undefined ? { formulaWrite: opts.formulaWrite } : {}),
    ...(opts?.formulaDepth !== undefined ? { formulaDepth: opts.formulaDepth } : {}),
  };

  const writeBatch = async (patch: Record<string, CustomFieldValue | null>) => {
    if (bucket.hostKind === 'project') {
      if (typeof writer.writeProjectBatch === 'function') {
        await writer.writeProjectBatch(tx, actorId, targetProjectId, patch, formulaOpts);
        return;
      }
      for (const [fid, val] of Object.entries(patch)) {
        await writer.writeProject(tx, actorId, targetProjectId, fid, val, formulaOpts);
      }
      return;
    }
    if (typeof writer.writeNodeBatch === 'function') {
      await writer.writeNodeBatch(tx, actorId, targetProjectId, bucket.hostId, patch, {
        includeActor,
        ...formulaOpts,
      });
      return;
    }
    for (const [fid, val] of Object.entries(patch)) {
      await writer.writeNode(tx, actorId, targetProjectId, bucket.hostId, fid, val, {
        includeActor,
        ...formulaOpts,
      });
    }
  };

  try {
    await withSavepoint(tx, `pf_b_${bucket.hostId.slice(0, 8)}`, () => writeBatch(bucket.patch));
    return failed;
  } catch (error) {
    if (isTransientPgError(error)) throw error;
    if (bucket.changed.length === 1) {
      failed.add(bucket.changed[0]!.fieldId);
      logger?.debug(
        { hostId: bucket.hostId, fieldId: bucket.changed[0]!.fieldId, error: String(error) },
        'Значение формулы не записано',
      );
      return failed;
    }
  }
  for (const item of bucket.changed) {
    try {
      await withSavepoint(tx, `pf_${item.fieldId.slice(0, 8)}`, () =>
        writeBatch({ [item.fieldId]: item.value }),
      );
    } catch (error) {
      if (isTransientPgError(error)) throw error;
      failed.add(item.fieldId);
      logger?.debug(
        { hostId: bucket.hostId, fieldId: item.fieldId, error: String(error) },
        'Значение формулы не записано',
      );
    }
  }
  return failed;
}

/** Собирает id папок поддерева для пересчёта структуры при переносе/удалении. */
export function collectSubtreeNodeIds(
  tree: readonly { id: string; parentId: string | null; order: string }[],
  rootIds: readonly string[],
): string[] {
  const roots = [...new Set(rootIds)];
  if (roots.length === 0) return [];
  const children = childrenByParent(tree as never);
  const known = new Set(tree.map((node) => node.id));
  const affected = new Set<string>();
  for (const root of roots) {
    if (!known.has(root)) continue;
    const stack = [root];
    while (stack.length > 0) {
      const current = stack.pop()!;
      if (affected.has(current)) continue;
      affected.add(current);
      for (const child of children.get(current) ?? []) stack.push(child.id);
    }
  }
  return [...affected];
}

/** Загружает карту `nodeId → projectId` для всех папок-хостов набора ячеек. */
export async function loadNodeProjectMapForCells(
  nodes: Pick<ProjectNodesRepository, 'listByIds'>,
  cells: readonly FormulaCellRef[],
  tx: TransactionClient,
): Promise<Map<string, string>> {
  const nodeHostIds = [
    ...new Set(cells.filter((cell) => cell.hostKind === 'node').map((cell) => cell.hostId)),
  ];
  const nodeProjectMap = new Map<string, string>();
  if (nodeHostIds.length > 0 && typeof nodes.listByIds === 'function') {
    const nodeRows = await nodes.listByIds(nodeHostIds, tx);
    for (const row of nodeRows) nodeProjectMap.set(row.id, row.projectId);
  }
  return nodeProjectMap;
}

/**
 * Группирует пересчитанные ячейки по хосту (`project` / `node`), пишет батчами
 * в детерминированном порядке блокировок и эмитит `FORMULA_CHANGED` для успешных ошибок.
 */
export async function flushRecalcHostBuckets(params: {
  writer: ProjectValuesWriter;
  events: ProjectFormulaEvents;
  logger: Pick<PinoLogger, 'debug'> | undefined;
  tx: TransactionClient;
  actorId: string | null;
  projectId: string;
  depth: number;
  nodeProjectMap: ReadonlyMap<string, string>;
  outcomes: readonly { cell: FormulaCellRef; outcome: FormulaRecalcOutcome }[];
}): Promise<void> {
  const { writer, events, logger, tx, actorId, projectId, depth, nodeProjectMap, outcomes } =
    params;
  type PendingHost = ProjectHostWriteBucket & {
    changed: Array<{ fieldId: string; value: CustomFieldValue | null }>;
    errors: Array<{ fieldId: string; hasError: boolean }>;
  };
  const byHost = new Map<string, PendingHost>();
  for (const { cell, outcome } of outcomes) {
    if (cell.hostKind !== 'project' && cell.hostKind !== 'node') continue;
    if (outcome.silent && outcome.error?.code !== 'cycle') continue;
    const targetProjectId =
      cell.hostKind === 'project' ? cell.hostId : (nodeProjectMap.get(cell.hostId) ?? projectId);
    const key = `${cell.hostKind}:${cell.hostId}`;
    const bucket = byHost.get(key) ?? {
      hostKind: cell.hostKind,
      hostId: cell.hostId,
      targetProjectId,
      patch: {},
      changed: [],
      errors: [],
    };
    if (outcome.changed) {
      bucket.patch[cell.fieldId] = outcome.value;
      bucket.changed.push({ fieldId: cell.fieldId, value: outcome.value });
    }
    if (outcome.errorChanged) {
      bucket.errors.push({ fieldId: cell.fieldId, hasError: outcome.error !== null });
    }
    byHost.set(key, bucket);
  }
  const orderedBuckets = [...byHost.values()].sort((a, b) => {
    if (a.hostKind !== b.hostKind) return a.hostKind === 'project' ? -1 : 1;
    const cmpProj = a.targetProjectId.localeCompare(b.targetProjectId);
    return cmpProj !== 0 ? cmpProj : a.hostId.localeCompare(b.hostId);
  });
  for (const bucket of orderedBuckets) {
    const failed = await writeProjectHostBucket(writer, logger, tx, actorId, bucket, {
      formulaWrite: true,
      formulaDepth: depth,
    });
    for (const err of bucket.errors) {
      if (failed.has(err.fieldId)) continue;
      await events.emitChanged(
        tx,
        actorId,
        bucket.hostKind,
        bucket.hostId,
        bucket.targetProjectId,
        err.fieldId,
        err.hasError,
      );
    }
  }
}
