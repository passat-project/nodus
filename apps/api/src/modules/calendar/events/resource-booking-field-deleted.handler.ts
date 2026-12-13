import { Injectable } from '@nestjs/common';
import { CUSTOM_FIELD_EVENTS, type DomainEvent, type DomainEventHandler } from '@nodus/contracts';

import { ResourceBookingsRepository } from '../bookings/resource-bookings.repository.js';

/**
 * Безусловная фоновая очистка удалённого портального атрибута из `resource_bookings.custom_fields`
 * (#470, Р5/Р7): исполняется при `custom_field.definition_changed { change: 'deleted' }`
 * даже при выключенном фичефлаге `calendar`, чтобы не копить мёртвые ключи в JSONB.
 */
@Injectable()
export class ResourceBookingFieldDeletedHandler implements DomainEventHandler<
  Record<string, unknown>
> {
  static readonly eventType = CUSTOM_FIELD_EVENTS.DEFINITION_CHANGED;

  constructor(private readonly bookingsRepo: ResourceBookingsRepository) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const payload = event.payload as { definitionId?: string; change?: string };
    if (payload.change !== 'deleted' || typeof payload.definitionId !== 'string') return;
    await this.bookingsRepo.bulkRemoveCustomField(payload.definitionId);
  }
}
