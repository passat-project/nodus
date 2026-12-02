import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import {
  CUSTOM_FIELD_EVENTS,
  customFieldDefinitionChangedPayloadSchema,
  type DomainEvent,
} from '@nodus/contracts';

import { UsersRepository } from '../users.repository.js';

/**
 * Уборка значений атрибута сотрудника при удалении определения (#814).
 * Колонка `users.custom_fields` — здесь (I3): определение живёт в
 * custom-fields, единственный законный канал — событие
 * `custom_field.definition_changed` с `change='deleted'`.
 *
 * Идемпотентен: `custom_fields - key` по строкам, где ключ ещё есть; повторная
 * доставка outbox ничего не меняет. Пачки по 500 строк — не одна транзакция
 * на таблицу; оборванная на середине уборка дочищается повтором, осиротевший
 * ключ без определения не читается (валидатор — `unknown`).
 */
@Injectable()
export class EmployeeFieldValuesCleanupHandler {
  static readonly eventType = CUSTOM_FIELD_EVENTS.DEFINITION_CHANGED;

  constructor(
    private readonly users: UsersRepository,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(EmployeeFieldValuesCleanupHandler.name);
  }

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = customFieldDefinitionChangedPayloadSchema.safeParse(event.payload);
    if (!parsed.success || parsed.data.change !== 'deleted') return;
    const fieldId = parsed.data.definitionId;
    const removed = await this.users.removeCustomFieldValues(fieldId);
    this.logger.debug({ fieldId, removed }, 'Значения удалённого атрибута убраны из карточек');
  }
}
