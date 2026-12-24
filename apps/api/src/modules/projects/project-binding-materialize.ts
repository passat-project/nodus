import type { Logger } from '@nestjs/common';
import { FORMULA_LIMITS, type CustomFieldValue } from '@nodus/contracts';

import { isTransientPgError, withSavepoint } from '../../core/database/savepoint.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';
import type { FormulaCells } from '../custom-fields/ports/formula-cells.port.js';
import { writeProjectHostBucket } from './project-formula-recalc.helpers.js';
import type { ProjectValuesWriter } from './project-values.writer.js';

/**
 * Вычисляет и материализует формулы привязки (`field_bindings.default_formula`)
 * для проекта или папки структуры в одном батче под `SAVEPOINT` (BIZ-08).
 * Захватывает замок хоста (`lockProject`/`lockNode`) строго ДО `computeBindingValues`,
 * исключая перезапись конкурентного PATCH старым снимком.
 */
export async function materializeProjectHostBindings(args: {
  tx: TransactionClient;
  cells: FormulaCells;
  writer: ProjectValuesWriter;
  hostKind: 'project' | 'node';
  projectId: string;
  hostId: string;
  actorId: string | null;
  placeId?: string | null;
  includeActor?: boolean;
  /** Текущая глубина каскада пересчёта (стоп-кран при превышении `FORMULA_LIMITS.cascadeDepth`). */
  depth?: number;
  log?: Pick<Logger, 'warn'> | { debug: (...a: unknown[]) => void };
}): Promise<void> {
  const {
    tx,
    cells,
    writer,
    hostKind,
    projectId,
    hostId,
    actorId,
    placeId,
    includeActor,
    depth = 0,
    log,
  } = args;
  if (!cells.computeBindingValues) return;
  // Защита от бесконечного каскада материализации формул привязки.
  if (depth > FORMULA_LIMITS.cascadeDepth) {
    if (log && 'warn' in log) {
      log.warn(
        { hostKind, hostId, depth },
        'Превышена максимальная глубина каскада формул привязки — пересчёт остановлен',
      );
    }
    return;
  }

  // Захватываем блокировку хоста ДО вычисления формул (защита от TOCTOU с параллельным PATCH).
  const targetProjectId = hostKind === 'project' ? hostId : projectId;
  if (hostKind === 'project') {
    if (typeof writer.lockProject === 'function') {
      if (!(await writer.lockProject(tx, targetProjectId))) return;
    }
  } else if (typeof writer.lockNode === 'function') {
    await writer.lockNode(tx, targetProjectId, hostId);
  }

  let computed;
  try {
    computed = await withSavepoint(tx, `pbc_${hostId.slice(0, 8)}`, () =>
      cells.computeBindingValues!(tx, hostKind, hostId, {
        ...(placeId !== undefined ? { placeId } : {}),
      }),
    );
  } catch (error) {
    if (isTransientPgError(error)) throw error;
    if (log && 'debug' in log) {
      log.debug(
        { hostKind, hostId, error: error instanceof Error ? error.message : String(error) },
        'Формулы привязки проекта/папки не вычислены',
      );
    }
    return;
  }
  if (computed.changedFields.length === 0) return;

  const patch: Record<string, CustomFieldValue | null> = {};
  const changed: Array<{ fieldId: string; value: CustomFieldValue | null }> = [];
  for (const fieldId of computed.changedFields) {
    const val = computed.values[fieldId] ?? null;
    patch[fieldId] = val;
    changed.push({ fieldId, value: val });
  }
  const debugLog = log && 'debug' in log ? log : undefined;
  await writeProjectHostBucket(
    writer,
    debugLog as never,
    tx,
    actorId,
    { hostKind, hostId, targetProjectId, patch, changed },
    { includeActor, formulaWrite: true, formulaDepth: depth },
  );
}
