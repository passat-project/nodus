import { Inject, Injectable, Optional, forwardRef } from '@nestjs/common';
import {
  isFieldFormSlot,
  type CustomFieldValue,
  type FilterGroup,
  type RegistryRef,
} from '@nodus/contracts';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { FilterTreeEvalContext } from '../../../core/ports/filter-tree-eval.port.js';
import {
  countMatchingRegistryRows,
  filterMatchingRegistryRowIds,
} from './registry-filter-match.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import type { ProjectActor } from '../../projects/ports/project-reader.port.js';
import type {
  RegistryFormUsageInfo,
  RegistryReader,
  RegistryRowRefInfo,
} from '../ports/registry-reader.port.js';
import { RegistriesRepository } from '../registries.repository.js';
import { parseRegistryForm } from '../registries.service.js';
import { RegistryAccessService } from '../registry-access.service.js';
import { computeRegistryRowDisplayTitle } from '../registry-rows-hydrator.js';
import { RegistryRowsRepository } from '../registry-rows.repository.js';

/**
 * Реализация read-порта реестров (`REGISTRY_READER`, #636):
 * обслуживает `custom-fields` (ссылки `registry_row`, usage, очистка форм),
 * `views` (права на реестр) и навигацию (доступность вкладки «Реестры»).
 * Соблюдает фичефлаг `registries` (I10) — при выключенном модуле отвечает fail-closed.
 */
@Injectable()
export class RegistryReaderProvider implements RegistryReader {
  constructor(
    private readonly registries: RegistriesRepository,
    private readonly rows: RegistryRowsRepository,
    private readonly access: RegistryAccessService,
    @Inject(forwardRef(() => CUSTOM_FIELD_REGISTRY))
    private readonly cfRegistry: CustomFieldRegistry,
    @Optional() private readonly flags?: FeatureFlagService,
    @Optional() private readonly prisma?: PrismaService,
  ) {}

  private async isModuleEnabled(): Promise<boolean> {
    return this.flags ? this.flags.isEnabled('registries') : true;
  }

  async listRefs(ids?: readonly string[], tx?: TransactionClient): Promise<RegistryRef[]> {
    if (!(await this.isModuleEnabled())) return [];
    const list = await this.registries.findAll({ includeArchived: Boolean(ids), ids }, tx);
    return list.map((r) => ({
      id: r.id,
      name: r.name,
      icon: r.icon,
      color: r.color,
      archivedAt: r.archivedAt ? r.archivedAt.toISOString() : null,
    }));
  }

  async existsActive(id: string, tx?: TransactionClient): Promise<boolean> {
    if (!(await this.isModuleEnabled())) return false;
    const reg = await this.registries.findById(id, tx);
    return reg !== null && reg.archivedAt === null;
  }

  /** Метаданные формы активного реестра для окна дозаполнения шага `add_registry_row` (#557). */
  async findFormMeta(registryId: string, tx?: TransactionClient) {
    if (!(await this.isModuleEnabled())) return null;
    const reg = await this.registries.findById(registryId, tx);
    if (!reg || reg.archivedAt) return null;
    return { id: reg.id, name: reg.name, form: parseRegistryForm(reg.formJson) };
  }

  async countRowsWithField(fieldId: string, tx?: TransactionClient): Promise<number> {
    if (!(await this.isModuleEnabled())) return 0;
    return this.rows.countWithField(fieldId, tx);
  }

  /** Число строк реестров с > 1 значением в массиве атрибута (#1748). */
  async countRowsWithMultiField(fieldId: string, tx?: TransactionClient): Promise<number> {
    return this.rows.countWithMultiField(fieldId, tx);
  }

  /** Нормализует `[x] → x` и удаляет `[]` в строках реестров при сужении `multiple` (#1748). */
  async normalizeRowsSingleField(fieldId: string, tx?: TransactionClient): Promise<void> {
    await this.rows.normalizeSingleField(fieldId, tx);
  }

  async listFormsUsingField(
    fieldId: string,
    tx?: TransactionClient,
  ): Promise<RegistryFormUsageInfo[]> {
    if (!(await this.isModuleEnabled())) return [];
    const list = await this.registries.findAll({ includeArchived: true }, tx);
    const result: RegistryFormUsageInfo[] = [];
    for (const reg of list) {
      const form = parseRegistryForm(reg.formJson);
      if (form.fields.some((s) => isFieldFormSlot(s) && s.fieldId === fieldId)) {
        result.push({ registryId: reg.id, name: reg.name });
      }
    }
    return result;
  }

  /**
   * Проверяет наличие строк реестров, привязанных к папке структуры, напрямую по БД
   * независимо от фичефлага `registries` (fail-closed), чтобы удаление папки не создавало сирот.
   */
  hasRowsForNode(nodeId: string, tx?: TransactionClient): Promise<boolean> {
    return this.rows.hasForNode(nodeId, tx);
  }

  removeFieldFromForms(
    fieldId: string,
    registryIds: readonly string[] | null,
    tx: TransactionClient,
  ): Promise<void> {
    return this.registries.removeFieldFromForms(fieldId, registryIds, tx);
  }

  async rowVisibleFor(
    rowId: string,
    registryId: string,
    actor: ProjectActor,
    tx?: TransactionClient,
  ): Promise<boolean> {
    if (!(await this.isModuleEnabled())) return false;
    const reg = await this.registries.findById(registryId, tx);
    if (!reg || reg.archivedAt) return false;
    const accessActor = await this.access.resolveActor(actor, tx);
    const viewer = this.access.viewerAccessFor(reg.accessJson, accessActor, {
      appendOnly: reg.appendOnly,
    });
    if (!viewer.canView) return false;
    const row = await this.rows.findById(registryId, rowId, tx);
    if (!row) return false;
    return this.access.isRowContextVisible(row, actor, { fresh: true });
  }

  /** Батч-проверка видимости строк в указанном реестре для актора (без N+1, #1748). */
  async rowsVisibleFor(
    rowIds: readonly string[],
    registryId: string,
    actor: ProjectActor,
    tx?: TransactionClient,
  ): Promise<ReadonlySet<string>> {
    if (rowIds.length === 0 || !(await this.isModuleEnabled())) return new Set();
    const reg = await this.registries.findById(registryId, tx);
    if (!reg || reg.archivedAt) return new Set();
    const accessActor = await this.access.resolveActor(actor, tx);
    const viewer = this.access.viewerAccessFor(reg.accessJson, accessActor, {
      appendOnly: reg.appendOnly,
    });
    if (!viewer.canView) return new Set();
    const found = await this.rows.findManyByIds([...new Set(rowIds)], tx);
    const matched = found.filter((row) => row.registryId === registryId);
    const visible = await this.access.filterVisibleRows(matched, actor, { fresh: true });
    return new Set(visible.map((row) => row.id));
  }

  /** Проверка существования строки в активном реестре (trusted-запись шага/формулы). */
  async rowExistsInRegistry(
    rowId: string,
    registryId: string,
    tx?: TransactionClient,
  ): Promise<boolean> {
    if (!(await this.isModuleEnabled())) return false;
    const reg = await this.registries.findById(registryId, tx);
    if (!reg || reg.archivedAt) return false;
    const row = await this.rows.findById(registryId, rowId, tx);
    return row !== null;
  }

  /** Батч-проверка существования строк в неархивном реестре (trusted, без N+1, #1748). */
  async rowsExistInRegistry(
    rowIds: readonly string[],
    registryId: string,
    tx?: TransactionClient,
  ): Promise<ReadonlySet<string>> {
    if (rowIds.length === 0 || !(await this.isModuleEnabled())) return new Set();
    const reg = await this.registries.findById(registryId, tx);
    if (!reg || reg.archivedAt) return new Set();
    const found = await this.rows.findManyByIds([...new Set(rowIds)], tx);
    return new Set(found.filter((row) => row.registryId === registryId).map((row) => row.id));
  }

  async rowRefsFor(
    actor: ProjectActor | undefined,
    rowIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<RegistryRowRefInfo[]> {
    // Fail-closed: без актора или при выключенном флаге ссылки на строки не раскрываются.
    if (!actor || rowIds.length === 0 || !(await this.isModuleEnabled())) return [];
    const foundRows = await this.rows.findManyByIds([...new Set(rowIds)], tx);
    if (foundRows.length === 0) return [];

    const regIds = [...new Set(foundRows.map((r) => r.registryId))];
    const [regs, accessActor, allDefs] = await Promise.all([
      this.registries.findAll({ includeArchived: true, ids: regIds }, tx),
      this.access.resolveActor(actor, tx),
      this.cfRegistry.definitions(undefined, tx),
    ]);
    const regMap = new Map(regs.map((r) => [r.id, r]));
    // Сначала фильтруем строки по правам самого реестра, затем батчево проверяем видимость
    // контекстов за 1 раунд без N+1 (PERF-06).
    const eligibleRows = foundRows.filter((row) => {
      const reg = regMap.get(row.registryId);
      if (!reg) return false;
      const viewer = this.access.viewerAccessFor(reg.accessJson, accessActor, {
        appendOnly: reg.appendOnly,
      });
      return viewer.canView && (!reg.archivedAt || accessActor.canManage);
    });
    if (eligibleRows.length === 0) return [];

    const visibleRows =
      typeof this.access.filterVisibleRows === 'function'
        ? await this.access.filterVisibleRows(eligibleRows, actor)
        : (
            await Promise.all(
              eligibleRows.map(async (row) =>
                (await this.access.isRowContextVisible(row, actor)) ? row : null,
              ),
            )
          ).filter((row): row is (typeof eligibleRows)[number] => row !== null);

    const defsByRegistry = new Map<string, typeof allDefs>();
    for (const def of allDefs) {
      for (const regId of def.bindings.registryIds) {
        const list = defsByRegistry.get(regId) ?? [];
        list.push(def);
        defsByRegistry.set(regId, list);
      }
    }

    return visibleRows.map((row) => {
      const reg = regMap.get(row.registryId)!;
      const defsForReg = defsByRegistry.get(reg.id) ?? [];
      const cf = (row.customFields ?? {}) as Record<string, CustomFieldValue>;
      return {
        id: row.id,
        registryId: reg.id,
        name: computeRegistryRowDisplayTitle(reg, cf, defsForReg, row.id),
      };
    });
  }

  async hasAccessibleRegistry(actor: ProjectActor): Promise<boolean> {
    if (!(await this.isModuleEnabled())) return false;
    const accessActor = await this.access.resolveActor(actor);
    if (accessActor.canManage) return true;
    const regs = await this.registries.findAll({ includeArchived: false });
    return regs.some((r) => this.access.viewerAccessFor(r.accessJson, accessActor).canView);
  }

  async canViewRegistry(
    registryId: string,
    actor: ProjectActor,
    tx?: TransactionClient,
  ): Promise<boolean> {
    if (!(await this.isModuleEnabled())) return false;
    const reg = await this.registries.findById(registryId, tx);
    if (!reg) return false;
    const accessActor = await this.access.resolveActor(actor, tx);
    const viewer = this.access.viewerAccessFor(reg.accessJson, accessActor, {
      appendOnly: reg.appendOnly,
    });
    return viewer.canView && (!reg.archivedAt || accessActor.canManage);
  }

  /** Проверка права актора на конкретную операцию в неархивном реестре (шаги процессов/видов). */
  async canAccessRegistryAction(
    registryId: string,
    action: 'view' | 'create' | 'edit' | 'delete',
    actor: ProjectActor,
    tx?: TransactionClient,
  ): Promise<boolean> {
    if (!(await this.isModuleEnabled())) return false;
    const reg = await this.registries.findById(registryId, tx);
    if (!reg || reg.archivedAt) return false;
    const accessActor = await this.access.resolveActor(actor, tx);
    if (accessActor.canManage) return true;
    const viewer = this.access.viewerAccessFor(reg.accessJson, accessActor, {
      appendOnly: reg.appendOnly,
    });
    if (action === 'view') return viewer.canView;
    if (action === 'create') return viewer.canView && viewer.canCreate;
    if (action === 'edit') return viewer.canView && viewer.canEdit;
    return viewer.canView && viewer.canDelete;
  }

  /** Число видимых актёру строк реестра, подходящих под `filterTree` (#1749). */
  async countMatchingFilter(ctx: FilterTreeEvalContext): Promise<number> {
    if (!this.prisma || !(await this.isModuleEnabled())) return 0;
    return countMatchingRegistryRows(this.prisma, this.registries, this.access, ctx);
  }

  /** Подмножество `rowIds`, видимых актёру и удовлетворяющих `filterTree` (#1749). */
  async filterMatchingIds(
    rowIds: readonly string[],
    ctx: FilterTreeEvalContext & { filterTree: FilterGroup },
  ): Promise<ReadonlySet<string>> {
    if (rowIds.length === 0 || !this.prisma || !(await this.isModuleEnabled())) return new Set();
    return filterMatchingRegistryRowIds(this.prisma, this.registries, this.access, rowIds, ctx);
  }

  /** Блокирует строку реестра (`FOR UPDATE`) перед оценкой правил автоматизации. */
  async lockRow(tx: TransactionClient, rowId: string): Promise<void> {
    if (!(await this.isModuleEnabled())) return;
    await this.rows.lockManyForUpdate(tx, [rowId]);
  }
}
