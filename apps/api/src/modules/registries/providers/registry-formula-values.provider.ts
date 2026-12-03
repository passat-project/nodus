import { Injectable } from '@nestjs/common';
import type { CustomFieldValues } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type {
  FormulaRecordData,
  RecordReadOptions,
} from '../../custom-fields/ports/record-values.port.js';
import type {
  RegistryFormulaValues,
  RegistryLookupHostContext,
} from '../ports/registry-formula-values.port.js';
import { RegistriesRepository } from '../registries.repository.js';
import { RegistryAccessService } from '../registry-access.service.js';
import { RegistryRowsRepository, type RegistryRowRecord } from '../registry-rows.repository.js';

/** Преобразует запись `registry_rows` в `FormulaRecordData`. */
function toFormulaRecord(row: RegistryRowRecord): FormulaRecordData {
  return {
    kind: 'registry_row',
    id: row.id,
    projectId: row.projectId,
    nodeId: row.nodeId,
    parentId: row.taskId,
    placeId: row.registryId,
    confidential: false,
    values: (row.customFields ?? {}) as CustomFieldValues,
    system: {
      createdAt: row.createdAt.toISOString(),
      createdBy: row.createdBy,
      voided: row.voidedAt !== null,
      voidReason: row.voidReason,
    },
  };
}

/**
 * Реализация порта чтения строк реестров для движка формул (#632/#636) и общей выборки (#635).
 * Гарантирует соблюдение прав реестра и контекстной видимости (секретные проекты / скрытые задачи).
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
    opts?: RecordReadOptions,
    tx?: TransactionClient,
  ): Promise<FormulaRecordData | null> {
    const row = await this.rows.findByRowId(rowId, tx);
    if (!row) return null;
    if (opts?.actor) {
      const reg = await this.registries.findById(row.registryId, tx);
      if (!reg) return null;
      const accessActor = await this.access.resolveActor(opts.actor, tx);
      const viewer = this.access.viewerAccessFor(reg.accessJson, accessActor, reg.appendOnly);
      if (!viewer.canView) return null;
      const visible = await this.access.isRowContextVisible(row, opts.actor);
      if (!visible) return null;
    }
    return toFormulaRecord(row);
  }

  async rowsInScope(
    registryId: string,
    scope: 'self' | 'folder' | 'project' | 'all',
    host: RegistryLookupHostContext,
    opts?: RecordReadOptions & { limit?: number },
    tx?: TransactionClient,
  ): Promise<FormulaRecordData[]> {
    const reg = await this.registries.findById(registryId, tx);
    if (!reg) return [];

    if (opts?.actor) {
      const accessActor = await this.access.resolveActor(opts.actor, tx);
      const viewer = this.access.viewerAccessFor(reg.accessJson, accessActor, reg.appendOnly);
      if (!viewer.canView) return [];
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

    // Фильтрация контекстной видимости:
    // - с актором: скрываем строки секретных проектов и скрытых задач актора;
    // - без актора (фоновый пересчёт): допускаем только строки своего проекта или без проекта.
    if (opts?.actor) {
      const visibility = await this.access.resolveVisibilityFilter(opts.actor);
      const hiddenProjects = new Set(visibility.hiddenProjectIds);
      const hiddenTasks = new Set(visibility.hiddenTaskIds);
      return found
        .filter((row) => {
          if (row.projectId && hiddenProjects.has(row.projectId)) return false;
          if (row.taskId && hiddenTasks.has(row.taskId)) return false;
          return true;
        })
        .map(toFormulaRecord);
    }

    const hostProject = host.hostKind === 'project' ? host.hostId : host.projectId;
    return found
      .filter((row) => row.projectId === null || row.projectId === hostProject)
      .map(toFormulaRecord);
  }
}
