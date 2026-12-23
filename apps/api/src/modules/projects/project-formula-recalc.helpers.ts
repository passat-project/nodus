import type { PinoLogger } from 'nestjs-pino';
import type { CustomFieldValue } from '@nodus/contracts';

import { isTransientPgError, withSavepoint } from '../../core/database/savepoint.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';
import type { FormulaCellRef } from '../custom-fields/ports/formula-cells.port.js';
import type { ProjectValuesWriter } from './project-values.writer.js';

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
  opts?: { includeActor?: boolean },
): Promise<Set<string>> {
  const failed = new Set<string>();
  if (bucket.changed.length === 0) return failed;
  const targetProjectId = bucket.hostKind === 'project' ? bucket.hostId : bucket.targetProjectId;
  const includeActor = opts?.includeActor === true;

  const writeBatch = async (patch: Record<string, CustomFieldValue | null>) => {
    if (bucket.hostKind === 'project') {
      if (typeof writer.writeProjectBatch === 'function') {
        await writer.writeProjectBatch(tx, actorId, targetProjectId, patch);
        return;
      }
      for (const [fid, val] of Object.entries(patch)) {
        await writer.writeProject(tx, actorId, targetProjectId, fid, val);
      }
      return;
    }
    if (typeof writer.writeNodeBatch === 'function') {
      await writer.writeNodeBatch(tx, actorId, targetProjectId, bucket.hostId, patch, {
        includeActor,
      });
      return;
    }
    for (const [fid, val] of Object.entries(patch)) {
      await writer.writeNode(tx, actorId, targetProjectId, bucket.hostId, fid, val, {
        includeActor,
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
