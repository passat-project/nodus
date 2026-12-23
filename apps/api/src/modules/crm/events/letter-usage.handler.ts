import { Injectable, Logger } from '@nestjs/common';
import {
  CORRESPONDENCE_EVENTS,
  type DomainEvent,
  type LetterRegisteredPayload,
  type LetterUpdatedPayload,
} from '@nodus/contracts';

import { CounterpartyUsagesRepository } from '../counterparties/counterparty-usages.repository.js';

/** Проверяет ошибку внешнего ключа Prisma (`P2003`) при гонке с удалением контрагента. */
function isFkViolation(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === 'P2003';
}

/**
 * Проекция «письма контрагента» (#55, B6; ADR-0033 п.3): регистрация пишет
 * строку использования (корреспондент + подписант), правка обновляет её,
 * удаление спама — убирает. Обработчики идемпотентны (upsert/updateMany/
 * deleteMany), повторная доставка outbox безопасна.
 */
@Injectable()
export class LetterRegisteredUsageHandler {
  static readonly eventType = CORRESPONDENCE_EVENTS.LETTER_REGISTERED;
  private readonly logger = new Logger(LetterRegisteredUsageHandler.name);

  constructor(private readonly usages: CounterpartyUsagesRepository) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const payload = event.payload as unknown as LetterRegisteredPayload;
    if (!payload.counterpartyId) return;
    try {
      await this.usages.upsertLetter({
        sourceId: payload.letterId,
        counterpartyId: payload.counterpartyId,
        contactId: payload.signerId,
      });
    } catch (error) {
      if (isFkViolation(error)) {
        this.logger.warn(
          `Пропуск проекции использования письма: контрагент ${payload.counterpartyId} отсутствует (letterId=${payload.letterId})`,
        );
        return;
      }
      throw error;
    }
  }
}

@Injectable()
export class LetterUpdatedUsageHandler {
  static readonly eventType = CORRESPONDENCE_EVENTS.LETTER_UPDATED;
  private readonly logger = new Logger(LetterUpdatedUsageHandler.name);

  constructor(private readonly usages: CounterpartyUsagesRepository) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const payload = event.payload as unknown as LetterUpdatedPayload;
    if (payload.counterpartyId) {
      const current = await this.usages.findLetter(payload.letterId);
      // Черновик исходящего и новое входящее не участвуют в счётчике контрагента
      // до факта регистрации (`LETTER_REGISTERED`, #464); если же письмо уже
      // зарегистрировано (например, исходящее ранее без корреспондента), создаём строку.
      if (!current && payload.registered !== true) return;
      try {
        await this.usages.upsertLetter({
          sourceId: payload.letterId,
          counterpartyId: payload.counterpartyId,
          contactId:
            payload.signerId !== undefined ? payload.signerId : (current?.contactId ?? null),
        });
      } catch (error) {
        if (isFkViolation(error)) {
          this.logger.warn(
            `Пропуск обновления проекции письма: контрагент ${payload.counterpartyId} отсутствует (letterId=${payload.letterId})`,
          );
          return;
        }
        throw error;
      }
      return;
    }
    if (payload.signerId !== undefined) {
      await this.usages.updateLetterContact(payload.letterId, payload.signerId);
    }
  }
}

@Injectable()
export class LetterDeletedUsageHandler {
  static readonly eventType = CORRESPONDENCE_EVENTS.LETTER_DELETED;

  constructor(private readonly usages: CounterpartyUsagesRepository) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const letterId = event.payload.letterId;
    if (typeof letterId === 'string') await this.usages.deleteLetter(letterId);
  }
}
