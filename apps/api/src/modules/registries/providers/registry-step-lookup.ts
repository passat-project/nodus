import { ErrorCode, STEP_LIMITS } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { StepRegistryRowLookup } from '../ports/registry-step-writer.port.js';
import type { RegistryRecord } from '../registries.repository.js';
import type { RegistryAccessService } from '../registry-access.service.js';
import { matchesRegistryRowFilter } from '../registry-row.helpers.js';
import { RegistryRowsRepository, type RegistryRowRecord } from '../registry-rows.repository.js';

/** Размер страницы keyset-обхода строк реестра при поиске шагом процесса. */
const STEP_SCAN_PAGE = 500;
/** Потолок просканированных строк за один синхронный шаг кнопки (защита от DoS-блокировки tx). */
const STEP_MAX_SCAN = 2000;

/**
 * Находит целевые строки реестра для шагов `update_registry_row` / `delete_registry_row` (#636):
 * - держит жёсткую проектную границу и границу осиротевшей папки (чужой проект не затрагивается);
 * - при обращении к строке чужой задачи/письма проверяет видимость контекста глазами актора шага
 *   (`isRowContextVisible(..., { fresh: true })`, fail-closed без `RegistryAccessService`);
 * - обходит keyset-страницами с потолком `STEP_MAX_SCAN` (защита транзакции кнопки от полного скана);
 * - при `match === 'all'` прерывает с `too_many_records` сверх `STEP_LIMITS.records`.
 */
export async function findStepTargetRows(
  rows: RegistryRowsRepository,
  tx: TransactionClient,
  registry: RegistryRecord,
  params: StepRegistryRowLookup,
  access?: RegistryAccessService,
): Promise<RegistryRowRecord[]> {
  const stepActor = {
    id: params.context.actorId,
    permissions: params.context.actorPermissions ?? [],
  };
  const visibilityCache = new Map<string, boolean>();

  /** Быстрая синхронная проверка жёстких границ проекта и безпроектной папки. */
  const passesHardBoundary = (row: RegistryRowRecord): boolean => {
    if (row.projectId !== null && row.projectId !== params.context.projectId) return false;
    // Шаг из контекста проекта никогда не затрагивает общепортальные строки без проекта
    // (в т.ч. через `scope: 'all'` и `scope: 'ref_field'`) — исключает запись данных
    // секретного проекта в публичную строку и её удаление.
    if (params.context.projectId !== null && row.projectId === null) {
      return false;
    }
    if (row.nodeId !== null && row.projectId === null && row.nodeId !== params.context.nodeId) {
      return false;
    }
    return true;
  };

  /** Проверка видимости строки чужой задачи или письма глазами актора шага (fail-closed без `access`). */
  const isAllowedByContext = async (row: RegistryRowRecord): Promise<boolean> => {
    if (!passesHardBoundary(row)) return false;
    const foreignTask = row.taskId !== null && row.taskId !== params.context.taskId;
    const foreignLetter = row.letterId !== null && row.letterId !== params.context.letterId;
    if (!foreignTask && !foreignLetter) return true;
    if (!access) return false;
    const cacheKey = `${row.projectId ?? ''}:${row.nodeId ?? ''}:${row.taskId ?? ''}:${row.letterId ?? ''}`;
    const cached = visibilityCache.get(cacheKey);
    if (cached !== undefined) return cached;
    const visible = await access.isRowContextVisible(row, stepActor, { fresh: true });
    visibilityCache.set(cacheKey, visible);
    return visible;
  };

  if (params.scope === 'ref_field') {
    if (!params.refRowId) return [];
    const row = await rows.findById(registry.id, params.refRowId, tx);
    return row && !row.annulledAt && (await isAllowedByContext(row)) ? [row] : [];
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
  let scanned = 0;
  let after: { createdAt: Date; id: string } | undefined;
  for (;;) {
    const page = await rows.findActiveInScope({ ...baseQuery, after }, tx);
    if (page.length === 0) break;
    scanned += page.length;
    for (const row of page) {
      if (!passesHardBoundary(row)) continue;
      const cf = (row.customFields ?? {}) as Record<string, unknown>;
      if (!params.where.every((filter) => matchesRegistryRowFilter(cf, filter))) continue;
      if (!(await isAllowedByContext(row))) continue;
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
    if (scanned >= STEP_MAX_SCAN) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Too many registry rows scanned',
        { reason: 'too_many_records' },
        422,
      );
    }
    const last = page[page.length - 1]!;
    after = { createdAt: last.createdAt, id: last.id };
  }
  return matched;
}
