import { Injectable } from '@nestjs/common';
import { CUSTOM_FIELD_EVENTS, type DomainEvent, type DomainEventHandler } from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { RegistryRowsRepository } from '../registry-rows.repository.js';

/**
 * Фоновая очистка значений удалённого портального атрибута из `registry_rows.custom_fields` (#636):
 * идемпотентный обработчик события `custom_field.definition_changed { change: 'deleted' }`.
 */
@Injectable()
export class RegistryFieldDeletedHandler implements DomainEventHandler<Record<string, unknown>> {
  static readonly eventType = CUSTOM_FIELD_EVENTS.DEFINITION_CHANGED;

  constructor(
    private readonly rows: RegistryRowsRepository,
    private readonly txRunner: TransactionRunner,
  ) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const payload = event.payload as { definitionId?: string; change?: string };
    if (payload.change !== 'deleted' || typeof payload.definitionId !== 'string') return;
    await this.txRunner.run((tx) => this.rows.removeFieldKey(payload.definitionId!, tx));
  }
}
