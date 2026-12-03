import { ErrorCode, STEP_LIMITS } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { StepRegistryRowLookup } from '../ports/registry-step-writer.port.js';
import type { RegistryRecord } from '../registries.repository.js';
import { matchesRegistryRowFilter } from '../registry-row.helpers.js';
import { RegistryRowsRepository, type RegistryRowRecord } from '../registry-rows.repository.js';

/** Размер страницы keyset-обхода строк реестра при поиске шагом процесса (10k+). */
const STEP_SCAN_PAGE = 500;

/**
 * Находит целевые строки реестра для шагов `update_registry_row` / `delete_registry_row` (#636):
 * - держит границу изоляции проекта (чужой, в т.ч. секретный проект не затрагивается);
 * - обходит таблицу keyset-страницами по `STEP_SCAN_PAGE` без потолка 500 строк;
 * - при `match === 'all'` прерывает с `too_many_records` сверх `STEP_LIMITS.records`.
 */
export async function findStepTargetRows(
  rows: RegistryRowsRepository,
  tx: TransactionClient,
  registry: RegistryRecord,
  params: StepRegistryRowLookup,
): Promise<RegistryRowRecord[]> {
  const inHostProject = (row: RegistryRowRecord): boolean =>
    row.projectId === null || row.projectId === params.context.projectId;

  if (params.scope === 'ref_field') {
    if (!params.refRowId) return [];
    const row = await rows.findById(registry.id, params.refRowId, tx);
    return row && inHostProject(row) ? [row] : [];
  }

  const baseQuery: Omit<Parameters<RegistryRowsRepository['findActiveInScope']>[0], 'after'> = {
    registryId: registry.id,
    limit: STEP_SCAN_PAGE,
    orderDir: 'desc',
  };
  if (params.scope === 'self') {
    if (params.context.taskId) baseQuery.taskId = params.context.taskId;
    else if (params.context.letterId) baseQuery.letterId = params.context.letterId;
    else if (params.context.nodeId) baseQuery.nodeId = params.context.nodeId;
    else return [];
  } else if (params.scope === 'folder') {
    if (!params.context.nodeId) return [];
    baseQuery.nodeId = params.context.nodeId;
  } else if (params.scope === 'project') {
    if (!params.context.projectId) return [];
    baseQuery.projectId = params.context.projectId;
  }

  const matched: RegistryRowRecord[] = [];
  let after: { createdAt: Date; id: string } | undefined;
  for (;;) {
    const page = await rows.findActiveInScope({ ...baseQuery, after }, tx);
    if (page.length === 0) break;
    for (const row of page) {
      if (params.scope === 'all' && !inHostProject(row)) continue;
      const cf = (row.customFields ?? {}) as Record<string, unknown>;
      if (!params.where.every((filter) => matchesRegistryRowFilter(cf, filter))) continue;
      if (params.match === 'latest') return [row];
      matched.push(row);
      if (matched.length > STEP_LIMITS.records) {
        throw new DomainException(
          ErrorCode.VALIDATION_FAILED,
          'Too many matching registry rows',
          { reason: 'too_many_records' },
          422,
        );
      }
    }
    if (page.length < STEP_SCAN_PAGE) break;
    const last = page[page.length - 1]!;
    after = { createdAt: last.createdAt, id: last.id };
  }
  return matched;
}
