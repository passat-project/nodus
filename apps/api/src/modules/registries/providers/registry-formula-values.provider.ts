import { Injectable } from '@nestjs/common';
import type { CustomFieldValues } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { FormulaRecordData } from '../../custom-fields/ports/record-values.port.js';
import type {
  RegistryFormulaReadOptions,
  RegistryFormulaValues,
  RegistryLookupHostContext,
} from '../ports/registry-formula-values.port.js';
import { RegistriesRepository } from '../registries.repository.js';
import { parseRegistryAccess, RegistryAccessService } from '../registry-access.service.js';
import { RegistryRowsRepository, type RegistryRowRecord } from '../registry-rows.repository.js';

/** Преобразует запись `registry_rows` в `FormulaRecordData`. */
function toFormulaRecord(row: RegistryRowRecord): FormulaRecordData {
  return {
    kind: 'registry_row',
    id: row.id,
    projectId: row.projectId,
    nodeId: row.nodeId,
    parentId: row.taskId,
    letterId: row.letterId,
    placeId: row.registryId,
    confidential: false,
    values: (row.customFields ?? {}) as CustomFieldValues,
    system: {
      createdAt: row.createdAt.toISOString(),
      createdBy: row.createdBy,
    },
  };
}

/**
 * Реализация порта чтения строк реестров для движка формул (#632/#636) и общей выборки (#635).
 * Гарантирует соблюдение прав реестра и контекстной видимости:
 * - с актором: invoker-rights (`canView`, `archivedAt`, скрытые проекты/задачи/письма/папки);
 * - `unrestricted: true` (ТОЛЬКО честный квантор #635): все строки неархивного реестра;
 * - без актора и без `unrestricted` (фоновый пересчёт материализованной ячейки): fail-closed —
 *   только неархивные реестры с `view.mode === 'all'` и строки без контекста задачи/письма.
 */
@Injectable()
export class RegistryFormulaValuesProvider implements RegistryFormulaValues {
  constructor(
    private readonly registries: RegistriesRepository,
    private readonly rows: RegistryRowsRepository,
    private readonly access: RegistryAccessService,
  ) {}

  async record(
    rowId: string,
    opts?: RegistryFormulaReadOptions,
    tx?: TransactionClient,
  ): Promise<FormulaRecordData | null> {
    const row = await this.rows.findByRowId(rowId, tx);
    if (!row) return null;
    const reg = await this.registries.findById(row.registryId, tx);
    if (!reg) return null;

    if (opts?.unrestricted) {
      return reg.archivedAt ? null : toFormulaRecord(row);
    }

    if (opts?.actor) {
      const accessActor = await this.access.resolveActor(opts.actor, tx);
      const viewer = this.access.viewerAccessFor(reg.accessJson, accessActor);
      if (!viewer.canView || (reg.archivedAt && !accessActor.canManage)) return null;
      const visible = await this.access.isRowContextVisible(row, opts.actor);
      if (!visible) return null;
      return toFormulaRecord(row);
    }

    // Фоновый режим (без актора): fail-closed — только открытый неархивный реестр
    // и строки без потенциально ограниченного контекста задачи/письма.
    if (reg.archivedAt || parseRegistryAccess(reg.accessJson).view.mode !== 'all') return null;
    if (row.taskId !== null || row.letterId !== null) return null;
    return toFormulaRecord(row);
  }

  async rowsInScope(
    registryId: string,
    scope: 'self' | 'folder' | 'project' | 'all',
    host: RegistryLookupHostContext,
    opts?: RegistryFormulaReadOptions & { limit?: number },
    tx?: TransactionClient,
  ): Promise<FormulaRecordData[]> {
    const reg = await this.registries.findById(registryId, tx);
    if (!reg) return [];

    if (opts?.unrestricted) {
      if (reg.archivedAt) return [];
    } else if (opts?.actor) {
      const accessActor = await this.access.resolveActor(opts.actor, tx);
      const viewer = this.access.viewerAccessFor(reg.accessJson, accessActor);
      if (!viewer.canView || (reg.archivedAt && !accessActor.canManage)) return [];
    } else if (reg.archivedAt || parseRegistryAccess(reg.accessJson).view.mode !== 'all') {
      return [];
    }

    const query: Parameters<RegistryRowsRepository['findActiveInScope']>[0] = {
      registryId,
      limit: opts?.limit ?? 501,
      orderDir: 'asc',
    };

    if (scope === 'self') {
      if (host.hostKind === 'task') query.taskId = host.hostId;
      else if (host.hostKind === 'letter') query.letterId = host.hostId;
      else if (host.hostKind === 'node') query.nodeId = host.hostId;
      else if (host.hostKind === 'project') query.projectId = host.hostId;
      else return [];
    } else if (scope === 'folder') {
      const folderId = host.hostKind === 'node' ? host.hostId : host.nodeId;
      if (!folderId) return [];
      query.nodeId = folderId;
    } else if (scope === 'project') {
      const projId = host.hostKind === 'project' ? host.hostId : host.projectId;
      if (!projId) return [];
      query.projectId = projId;
    }

    const found = await this.rows.findActiveInScope(query, tx);

    if (opts?.unrestricted) {
      return found.map(toFormulaRecord);
    }

    if (opts?.actor) {
      const visibility = await this.access.resolveVisibilityFilter(opts.actor, { registryId });
      const hiddenProjects = new Set(visibility.hiddenProjectIds);
      const hiddenTasks = new Set(visibility.hiddenTaskIds);
      const hiddenLetters = new Set(visibility.hiddenLetterIds ?? []);
      const hiddenNodes = new Set(visibility.hiddenNodeIds ?? []);
      return found
        .filter((row) => {
          if (row.projectId && hiddenProjects.has(row.projectId)) return false;
          if (row.taskId && hiddenTasks.has(row.taskId)) return false;
          if (row.letterId && hiddenLetters.has(row.letterId)) return false;
          if (row.nodeId && hiddenNodes.has(row.nodeId)) return false;
          return true;
        })
        .map(toFormulaRecord);
    }

    // Без актора (материализованная общая ячейка): только строки без проекта или своего проекта,
    // и без контекста задачи/письма (может быть конфиденциальной/личной).
    const hostProject = host.hostKind === 'project' ? host.hostId : host.projectId;
    return found
      .filter(
        (row) =>
          (row.projectId === null || row.projectId === hostProject) &&
          row.taskId === null &&
          row.letterId === null,
      )
      .map(toFormulaRecord);
  }
}
