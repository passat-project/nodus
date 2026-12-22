import { Injectable, Logger } from '@nestjs/common';
import {
  PROJECT_EVENTS,
  SYSTEM_FIELD_IDS,
  type DomainEvent,
  type ProjectCreatedPayload,
  type ProjectUpdatedPayload,
} from '@nodus/contracts';

import { CounterpartyUsagesRepository } from '../counterparties/counterparty-usages.repository.js';

/** Проверяет ошибку внешнего ключа Prisma (`P2003`) при гонке с удалением контрагента. */
function isFkViolation(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === 'P2003';
}

/** Извлекает новое значение заказчика из `payload.clientId` либо из `customFieldChanges` (`projectClient`). */
function resolveUpdatedClientId(payload: ProjectUpdatedPayload): string | null | undefined {
  if (payload.clientId !== undefined) return payload.clientId;
  const cfChange = payload.customFieldChanges?.find(
    (change) => change.fieldId === SYSTEM_FIELD_IDS.projectClient,
  );
  if (!cfChange) return undefined;
  return typeof cfChange.to === 'string' && cfChange.to.length > 0 ? cfChange.to : null;
}

/**
 * Проекция «проекты контрагента» (#52, Р13; ADR-0033 п.3): создание с
 * заказчиком пишет строку использования, смена/снятие заказчика — правит
 * (значения в payload, crm не читает чужие таблицы, I3). Идемпотентно:
 * upsert/deleteMany, повторная доставка outbox безопасна. Статусы и
 * архив проекта строку не трогают — использование не исчезает.
 */
@Injectable()
export class ProjectCreatedUsageHandler {
  static readonly eventType = PROJECT_EVENTS.CREATED;
  private readonly logger = new Logger(ProjectCreatedUsageHandler.name);

  constructor(private readonly usages: CounterpartyUsagesRepository) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const payload = event.payload as unknown as ProjectCreatedPayload;
    if (!payload.clientId) return;
    try {
      await this.usages.upsertProject({
        sourceId: payload.projectId,
        counterpartyId: payload.clientId,
      });
    } catch (error) {
      if (isFkViolation(error)) {
        this.logger.warn(
          `Пропуск проекции использования проекта: контрагент ${payload.clientId} отсутствует (projectId=${payload.projectId})`,
        );
        return;
      }
      throw error;
    }
  }
}

@Injectable()
export class ProjectUpdatedUsageHandler {
  static readonly eventType = PROJECT_EVENTS.UPDATED;
  private readonly logger = new Logger(ProjectUpdatedUsageHandler.name);

  constructor(private readonly usages: CounterpartyUsagesRepository) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const payload = event.payload as unknown as ProjectUpdatedPayload;
    const nextClientId = resolveUpdatedClientId(payload);
    if (nextClientId === undefined) return; // смена полей без заказчика
    if (nextClientId === null) {
      // Заказчик снят — проект больше не «использует» контрагента.
      await this.usages.deleteProject(payload.projectId);
      return;
    }
    try {
      await this.usages.upsertProject({
        sourceId: payload.projectId,
        counterpartyId: nextClientId,
      });
    } catch (error) {
      if (isFkViolation(error)) {
        this.logger.warn(
          `Пропуск обновления проекции проекта: контрагент ${nextClientId} отсутствует (projectId=${payload.projectId})`,
        );
        return;
      }
      throw error;
    }
  }
}
