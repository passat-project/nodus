import { Injectable, Optional } from '@nestjs/common';
import {
  CUSTOM_FIELD_EVENTS,
  customFieldDefinitionChangedPayloadSchema,
  type DomainEvent,
  type DomainEventHandler,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { ResourceBookingsRepository } from '../bookings/resource-bookings.repository.js';
import { ResourceTypesRepository } from '../resource-types/resource-types.repository.js';

/**
 * Безусловная фоновая очистка удалённого портального атрибута из `resource_bookings.custom_fields`
 * и страховочная очистка осиротевших слотов из `resource_types.form_json` (#470, Р5/Р7):
 * исполняется при `custom_field.definition_changed { change: 'deleted' }` даже при выключенном
 * фичефлаге `calendar`, чтобы не оставлять мёртвых ключей в JSONB и слотов-сирот в формах.
 */
@Injectable()
export class ResourceBookingFieldDeletedHandler implements DomainEventHandler<
  Record<string, unknown>
> {
  static readonly eventType = CUSTOM_FIELD_EVENTS.DEFINITION_CHANGED;

  constructor(
    private readonly bookingsRepo: ResourceBookingsRepository,
    @Optional() private readonly typesRepo?: ResourceTypesRepository,
    @Optional() private readonly txRunner?: TransactionRunner,
  ) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = customFieldDefinitionChangedPayloadSchema.safeParse(event.payload);
    if (!parsed.success || parsed.data.change !== 'deleted') return;
    const { definitionId } = parsed.data;
    await this.bookingsRepo.bulkRemoveCustomField(definitionId);
    if (this.typesRepo && this.txRunner) {
      await this.txRunner.run((tx) => this.typesRepo!.removeFieldFromForms(definitionId, null, tx));
    }
  }
}
