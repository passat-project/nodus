import { Inject, Injectable, Optional, forwardRef } from '@nestjs/common';
import { isFieldFormSlot, type CustomFieldValue, type RegistryRef } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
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

  async countRowsWithField(fieldId: string, tx?: TransactionClient): Promise<number> {
    if (!(await this.isModuleEnabled())) return 0;
    return this.rows.countWithField(fieldId, tx);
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
    const viewer = this.access.viewerAccessFor(reg.accessJson, accessActor);
    if (!viewer.canView) return false;
    const row = await this.rows.findById(registryId, rowId, tx);
    if (!row) return false;
    return this.access.isRowContextVisible(row, actor, { fresh: true });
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

    const out: RegistryRowRefInfo[] = [];
    for (const row of foundRows) {
      const reg = regMap.get(row.registryId);
      if (!reg) continue;
      const viewer = this.access.viewerAccessFor(reg.accessJson, accessActor);
      if (!viewer.canView || (reg.archivedAt && !accessActor.canManage)) continue;
      if (!(await this.access.isRowContextVisible(row, actor))) continue;
      const defsForReg = allDefs.filter((d) => d.bindings.registryIds.includes(reg.id));
      const cf = (row.customFields ?? {}) as Record<string, CustomFieldValue>;
      out.push({
        id: row.id,
        registryId: reg.id,
        name: computeRegistryRowDisplayTitle(reg, cf, defsForReg, row.id),
      });
    }
    return out;
  }

  async hasAccessibleRegistry(actor: ProjectActor): Promise<boolean> {
    if (!(await this.isModuleEnabled())) return false;
    const accessActor = await this.access.resolveActor(actor);
    if (accessActor.canManage) return true;
    const regs = await this.registries.findAll({ includeArchived: false });
    return regs.some((r) => this.access.viewerAccessFor(r.accessJson, accessActor).canView);
  }

  async canViewRegistry(registryId: string, actor: ProjectActor): Promise<boolean> {
    if (!(await this.isModuleEnabled())) return false;
    const reg = await this.registries.findById(registryId);
    if (!reg) return false;
    const accessActor = await this.access.resolveActor(actor);
    const viewer = this.access.viewerAccessFor(reg.accessJson, accessActor);
    return viewer.canView && (!reg.archivedAt || accessActor.canManage);
  }
}
