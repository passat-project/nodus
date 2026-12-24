import { Inject, Injectable, Optional, forwardRef } from '@nestjs/common';
import { Permission, type CustomFieldValues } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import type { FormulaRecordData } from '../../custom-fields/ports/record-values.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import type {
  FolderIndicatorRegistrySource,
  RegistryFormulaReadOptions,
  RegistryFormulaValues,
  RegistryLookupHostContext,
} from '../ports/registry-formula-values.port.js';
import { RegistriesRepository } from '../registries.repository.js';
import { parseRegistryAccess, RegistryAccessService } from '../registry-access.service.js';
import { RegistryRowsRepository, type RegistryRowRecord } from '../registry-rows.repository.js';

/** Анонимный актор без прав: `viewScopeFor` отдаёт в `hiddenProjectIds` ровно все секретные проекты. */
const PUBLIC_PROJECTS_PROBE = { id: '00000000-0000-0000-0000-000000000000', permissions: [] };

/**
 * Проба для изоляции `scope: 'project' | 'folder'` в общей выборке #635 (#856):
 * `PROJECT_VIEW_SECRET` не прячет открытые задачи внутри собственного секретного проекта,
 * но все `confidential`, `restricted`, личные и удалённые задачи попадают в `hiddenTaskIds`.
 */
const PROJECT_SCOPE_TASK_PROBE = {
  id: '00000000-0000-0000-0000-000000000000',
  permissions: [Permission.PROJECT_VIEW_SECRET],
};

/** Размер страницы keyset-обхода при выборке строк реестра для ВПР и общей выборки. */
const FORMULA_SCAN_PAGE = 500;

/** Преобразует запись `registry_rows` в `FormulaRecordData`. */
export function toFormulaRecord(row: RegistryRowRecord): FormulaRecordData {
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
 * Гарантирует соблюдение фичефлага `registries` (I10), прав реестра и контекстной видимости:
 * - с актором: invoker-rights (`canView`, `archivedAt`, скрытые проекты/задачи/письма/папки);
 * - `unrestricted: true` (ТОЛЬКО честный квантор #635): строки неархивного реестра
 *   (с изоляцией чужих проектов при `isolateHostProject`);
 * - без актора и без `unrestricted` (фоновый пересчёт / `PUT .../formula`): строгий fail-closed —
 *   только открытый неархивный реестр (`view.mode === 'all'`), без `taskId`/`letterId`/`nodeId`
 *   и только открытые (не секретные) проекты.
 */
@Injectable()
export class RegistryFormulaValuesProvider implements RegistryFormulaValues {
  constructor(
    private readonly registries: RegistriesRepository,
    private readonly rows: RegistryRowsRepository,
    private readonly access: RegistryAccessService,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
    @Optional() private readonly flags?: FeatureFlagService,
    @Optional()
    @Inject(forwardRef(() => CUSTOM_FIELD_REGISTRY))
    private readonly cfRegistry?: CustomFieldRegistry,
  ) {}

  private async isModuleEnabled(): Promise<boolean> {
    if (!this.flags) return true;
    return this.flags.isEnabled('registries');
  }

  /** Множество секретных проектов портала (свежее чтение без TTL-кэша, fail-closed без `projects`). */
  private async secretProjectIds(): Promise<ReadonlySet<string> | null> {
    if (!this.projects) return null;
    const scope =
      typeof this.projects.freshViewScopeFor === 'function'
        ? await this.projects.freshViewScopeFor(PUBLIC_PROJECTS_PROBE)
        : await this.projects.viewScopeFor(PUBLIC_PROJECTS_PROBE);
    return new Set(scope.hiddenProjectIds);
  }

  async record(
    rowId: string,
    opts?: RegistryFormulaReadOptions,
    tx?: TransactionClient,
  ): Promise<FormulaRecordData | null> {
    if (!(await this.isModuleEnabled())) return null;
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

    // Фоновый режим (без актора): только открытый неархивный реестр, без писем
    // и без чужих секретных проектов (SEC-1). Привязка к задаче/папке разрешена лишь
    // если строка принадлежит самому хосту (своя задача или папка без чужой задачи, #557).
    if (reg.archivedAt || parseRegistryAccess(reg.accessJson).view.mode !== 'all') return null;
    if (row.letterId !== null) return null;
    let isOwnHostRow = false;
    if (row.taskId !== null || row.nodeId !== null) {
      const refHost = opts?.refHost;
      const ownTaskRow = refHost?.kind === 'task' && row.taskId === refHost.id;
      const ownFolderRow =
        row.taskId === null &&
        row.nodeId !== null &&
        refHost !== undefined &&
        (refHost.kind === 'node' ? row.nodeId === refHost.id : row.nodeId === refHost.nodeId);
      if (!ownTaskRow && !ownFolderRow) return null;
      isOwnHostRow = true;
    }
    if (row.projectId !== null) {
      const refHost = opts?.refHost;
      // Внутри того же секретного проекта собственная строка задачи/папки доступна
      // для фоновой материализации формул (например «Номер в книге», #557).
      const sameSecretHost =
        isOwnHostRow &&
        refHost !== undefined &&
        refHost.kind !== 'letter' &&
        refHost.projectId === row.projectId;
      if (!sameSecretHost) {
        const secrets = await this.secretProjectIds();
        if (!secrets || secrets.has(row.projectId)) return null;
      }
    }
    return toFormulaRecord(row);
  }

  async rowsInScope(
    registryId: string,
    scope: 'self' | 'folder' | 'project' | 'all',
    host: RegistryLookupHostContext,
    opts?: RegistryFormulaReadOptions & { limit?: number },
    tx?: TransactionClient,
  ): Promise<FormulaRecordData[]> {
    if (!(await this.isModuleEnabled())) return [];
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

    const targetLimit = opts?.limit ?? 501;
    const baseQuery: Omit<Parameters<RegistryRowsRepository['findActiveInScope']>[0], 'after'> = {
      registryId,
      limit: Math.min(Math.max(targetLimit, 1), FORMULA_SCAN_PAGE),
      // Читаем с конца (самые свежие — первыми), чтобы на реестрах >500 строк не терять свежие записи.
      orderDir: 'desc',
    };

    if (scope === 'self') {
      if (host.hostKind === 'task') baseQuery.taskId = host.hostId;
      else if (host.hostKind === 'letter') baseQuery.letterId = host.hostId;
      else if (host.hostKind === 'node') baseQuery.nodeId = host.hostId;
      else if (host.hostKind === 'project') baseQuery.projectId = host.hostId;
      else return [];
    } else if (scope === 'folder') {
      const folderId = host.hostKind === 'node' ? host.hostId : host.nodeId;
      if (!folderId) return [];
      baseQuery.nodeId = folderId;
    } else if (scope === 'project') {
      const projId = host.hostKind === 'project' ? host.hostId : host.projectId;
      if (!projId) return [];
      baseQuery.projectId = projId;
    }

    const hostProject = host.hostKind === 'project' ? host.hostId : host.projectId;
    const predicate = await this.buildRowPredicate(
      registryId,
      scope,
      hostProject,
      host.hostKind,
      opts,
    );
    if (!predicate) return [];

    // Потолок сканирования (защита от DoS при множестве скрытых строк).
    const maxScan = Math.max(targetLimit * 5, 2500);
    const collected: RegistryRowRecord[] = [];
    let scanned = 0;
    let after: { createdAt: Date; id: string } | undefined;

    while (collected.length < targetLimit && scanned < maxScan) {
      const page = await this.rows.findActiveInScope({ ...baseQuery, after }, tx);
      if (page.length === 0) break;
      scanned += page.length;
      for (const row of page) {
        if (!predicate(row)) continue;
        collected.push(row);
        if (collected.length >= targetLimit) break;
      }
      if (page.length < baseQuery.limit) break;
      const last = page[page.length - 1]!;
      after = { createdAt: last.createdAt, id: last.id };
    }

    // Возвращаем в порядке возрастания createdAt (последняя — самая свежая для evaluateRegistryLookup).
    return collected.reverse().map(toFormulaRecord);
  }

  async folderIndicatorRows(
    registryId: string,
    projectId: string,
    nodeId: string,
    openTaskIds: ReadonlySet<string>,
    tx?: TransactionClient,
  ): Promise<FolderIndicatorRegistrySource[]> {
    if (!(await this.isModuleEnabled())) return [];
    const reg = await this.registries.findById(registryId, tx);
    if (!reg || reg.archivedAt) return [];
    // Определяем атрибут-номер строки: заголовочное поле реестра либо первый счётчик (#557).
    let numberFieldId = reg.titleFieldId;
    if (!numberFieldId && this.cfRegistry) {
      const defs = await this.cfRegistry.definitions(
        { target: { kind: 'registry_kind', id: registryId } },
        tx,
      );
      numberFieldId = defs.find((d) => d.type === 'counter')?.id ?? null;
    }
    const rows = await this.rows.findActiveInScope(
      { registryId, nodeId, limit: FORMULA_SCAN_PAGE, orderDir: 'desc' },
      tx,
    );
    const result: FolderIndicatorRegistrySource[] = [];
    for (const row of rows) {
      if (row.projectId !== null && row.projectId !== projectId) continue;
      // Защита от утечки контекста писем и конфиденциальных/ограниченных задач.
      if (row.letterId !== null) continue;
      if (row.taskId !== null && !openTaskIds.has(row.taskId)) continue;
      const customFields =
        row.customFields && typeof row.customFields === 'object' && !Array.isArray(row.customFields)
          ? (row.customFields as Record<string, unknown>)
          : {};
      const rawNum = numberFieldId ? customFields[numberFieldId] : null;
      const number =
        typeof rawNum === 'string' && rawNum.trim().length > 0
          ? rawNum.trim()
          : typeof rawNum === 'number'
            ? String(rawNum)
            : null;
      result.push({
        id: row.id,
        registryId: row.registryId,
        number,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        customFields,
      });
    }
    return result;
  }

  /** Строит предикат видимости строки для выбранного режима (`unrestricted` / `actor` / фон). */
  private async buildRowPredicate(
    registryId: string,
    scope: 'self' | 'folder' | 'project' | 'all',
    hostProject: string | null,
    hostKind: RegistryLookupHostContext['hostKind'],
    opts?: RegistryFormulaReadOptions,
  ): Promise<((row: RegistryRowRecord) => boolean) | null> {
    if (opts?.unrestricted) {
      if (opts.isolateHostProject && scope === 'all') {
        // Изоляция межпроектного оракула при `scope: 'all'` в общей выборке #635 (симметрия с фоновым режимом).
        return (row) =>
          (row.projectId === null || row.projectId === hostProject) &&
          row.taskId === null &&
          row.letterId === null &&
          row.nodeId === null;
      }
      const isolateProjectOrNodeScope =
        scope === 'project' ||
        scope === 'folder' ||
        (scope === 'self' && (hostKind === 'project' || hostKind === 'node'));
      if (opts.isolateHostProject && isolateProjectOrNodeScope) {
        // Изоляция оракула по строкам реестра, привязанным к письмам или конфиденциальным/restricted задачам (#856).
        const visibility = await this.access.resolveVisibilityFilter(PROJECT_SCOPE_TASK_PROBE, {
          registryId,
        });
        const hiddenTasks = new Set(visibility?.hiddenTaskIds ?? []);
        return (row) => {
          if (row.projectId !== null && row.projectId !== hostProject) return false;
          if (row.letterId !== null) return false;
          if (row.taskId !== null && hiddenTasks.has(row.taskId)) return false;
          return true;
        };
      }
      return () => true;
    }

    if (opts?.actor) {
      const visibility = await this.access.resolveVisibilityFilter(opts.actor, { registryId });
      const hiddenProjects = new Set(visibility.hiddenProjectIds);
      const hiddenTasks = new Set(visibility.hiddenTaskIds);
      const hiddenLetters = new Set(visibility.hiddenLetterIds ?? []);
      const hiddenNodes = new Set(visibility.hiddenNodeIds ?? []);
      return (row) => {
        if (row.projectId && hiddenProjects.has(row.projectId)) return false;
        if (row.taskId && hiddenTasks.has(row.taskId)) return false;
        if (row.letterId && hiddenLetters.has(row.letterId)) return false;
        if (row.nodeId && hiddenNodes.has(row.nodeId)) return false;
        return true;
      };
    }

    // Фоновый режим (без актора): только без task/letter/node, в пределах своего/общего открытого проекта.
    const secrets = await this.secretProjectIds();
    return (row) => {
      if (row.taskId !== null || row.letterId !== null || row.nodeId !== null) return false;
      if (row.projectId !== null) {
        if (!secrets || secrets.has(row.projectId)) return false;
        if (row.projectId !== hostProject) return false;
      }
      return true;
    };
  }
}
