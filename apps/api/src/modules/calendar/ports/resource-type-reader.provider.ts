import { Injectable, Optional } from '@nestjs/common';
import { ErrorCode, isFieldFormSlot, RESOURCE_EVENTS } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { ResourceTypesRepository } from '../resource-types/resource-types.repository.js';
import type {
  ResourceTypeFormUsageInfo,
  ResourceTypeReader,
  ResourceTypeRef,
} from './resource-type-reader.port.js';

/**
 * Реализация read-порта типов ресурсов (`RESOURCE_TYPE_READER`, #470, Р5).
 * Чтения подчиняются фичефлагу `calendar` (I10), а синхронная очистка слотов
 * `removeFieldFromForms` выполняется безусловно, чтобы удаление атрибута не оставляло сирот.
 */
@Injectable()
export class ResourceTypeReaderProvider implements ResourceTypeReader {
  constructor(
    private readonly repo: ResourceTypesRepository,
    private readonly events: EventBus,
    @Optional() private readonly flags?: FeatureFlagService,
  ) {}

  private async isModuleEnabled(): Promise<boolean> {
    return this.flags ? this.flags.isEnabled('calendar') : true;
  }

  async listRefs(ids?: readonly string[], tx?: TransactionClient): Promise<ResourceTypeRef[]> {
    if (!(await this.isModuleEnabled())) return [];
    const list = await this.repo.findAll({ includeArchived: Boolean(ids), ids }, tx);
    return list.map((t) => ({
      id: t.id,
      name: t.name,
      icon: t.icon,
      color: t.color,
      archivedAt: t.archivedAt ? t.archivedAt.toISOString() : null,
    }));
  }

  async assertBindable(id: string, tx?: TransactionClient): Promise<void> {
    if (!(await this.isModuleEnabled())) {
      throw new DomainException(
        ErrorCode.CUSTOM_FIELD_BINDING_INVALID,
        'Модуль ресурсов отключён: привязка к типу ресурса недоступна',
      );
    }
    const found = await this.repo.findById(id, tx);
    if (!found || found.archivedAt !== null) {
      throw new DomainException(
        ErrorCode.CUSTOM_FIELD_BINDING_INVALID,
        'Нельзя привязать атрибут к архивному или несуществующему типу ресурса',
      );
    }
  }

  async countBookingsWithField(fieldId: string, tx?: TransactionClient): Promise<number> {
    if (!(await this.isModuleEnabled())) return 0;
    return this.repo.countBookingsWithField(fieldId, tx);
  }

  /** Число броней с > 1 значением в массиве атрибута (даже при выключенном флаге проверяем БД честно, #1748). */
  async countBookingsWithMultiField(fieldId: string, tx?: TransactionClient): Promise<number> {
    return this.repo.countBookingsWithMultiField(fieldId, tx);
  }

  /** Нормализует `[x] → x` и удаляет `[]` в бронированиях при сужении `multiple` (#1748). */
  async normalizeBookingsSingleField(fieldId: string, tx?: TransactionClient): Promise<void> {
    await this.repo.normalizeBookingsSingleField(fieldId, tx);
  }

  async listFormsUsingField(
    fieldId: string,
    tx?: TransactionClient,
  ): Promise<ResourceTypeFormUsageInfo[]> {
    if (!(await this.isModuleEnabled())) return [];
    const list = await this.repo.findAll({ includeArchived: true }, tx);
    const result: ResourceTypeFormUsageInfo[] = [];
    for (const type of list) {
      const raw = type.formJson as { fields?: unknown[] } | null;
      const fields = Array.isArray(raw?.fields) ? raw.fields : [];
      if (fields.some((el) => isFieldFormSlot(el) && el.fieldId === fieldId)) {
        result.push({ resourceTypeId: type.id, name: type.name });
      }
    }
    return result;
  }

  async removeFieldFromForms(
    fieldId: string,
    targetIds: readonly string[] | null,
    tx: TransactionClient,
  ): Promise<void> {
    const touchedIds = await this.repo.removeFieldFromForms(fieldId, targetIds, tx);
    for (const typeId of touchedIds) {
      await this.events.emit(
        tx,
        RESOURCE_EVENTS.TYPE_CHANGED,
        { typeId, change: 'updated' },
        { actorId: null, aggregateType: 'resource_type', aggregateId: typeId },
      );
    }
  }
}
