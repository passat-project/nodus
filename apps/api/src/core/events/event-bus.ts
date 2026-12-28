import { Injectable } from '@nestjs/common';

import { Prisma } from '../../generated/prisma/client.js';
import { AutomationContext } from '../automation/automation-context.js';
import type { TransactionClient } from '../database/transaction-runner.js';
import { ClientTabContext, ORIGIN_TAB_PAYLOAD_KEY } from '../http/client-tab-context.js';

/** Метаданные события (не часть payload). */
export interface EmitEventMeta {
  /** UUID инициатора; null — системное событие. */
  actorId?: string | null;
  /** Тип агрегата в ед. числе (`task`, `letter`). */
  aggregateType?: string;
  /** UUID агрегата. */
  aggregateId?: string;
}

/**
 * Шина событий (канон — patterns.md): `emit(tx, 'module.action', payload)` —
 * outbox-запись в таблицу `events` в ТОЙ ЖЕ транзакции, что и изменение
 * сущности (I9). Payload минимальный (id + ключевые поля — api-conventions.md).
 * Самодельные публикации мимо outbox запрещены.
 * Доставку подписчикам выполняет `EventDispatcher`.
 *
 * Изменения, сделанные шагом кнопки или правилом (#634/#448), получают
 * отметку источника `payload.via` из `AutomationContext` — писатели модулей
 * о ней не знают. Явный `via` в payload не перезаписывается.
 *
 * Прямые HTTP-мутации из вкладки браузера (вне автоматизации) получают
 * служебную метку `_originTabId` из `ClientTabContext` (#1967), которую
 * `RedisStreamPublisher` поднимает в `RealtimeEnvelope.originTabId`.
 */
@Injectable()
export class EventBus {
  async emit(
    tx: TransactionClient,
    type: string,
    payload: Record<string, unknown>,
    meta: EmitEventMeta = {},
  ): Promise<void> {
    const via = AutomationContext.current();
    const originTabId = via ? undefined : ClientTabContext.current();
    let body = via && !('via' in payload) ? { ...payload, via } : payload;
    if (originTabId && !(ORIGIN_TAB_PAYLOAD_KEY in body)) {
      body = { ...body, [ORIGIN_TAB_PAYLOAD_KEY]: originTabId };
    }
    await tx.event.create({
      data: {
        type,
        actorId: meta.actorId ?? null,
        aggregateType: meta.aggregateType ?? null,
        aggregateId: meta.aggregateId ?? null,
        payload: body as Prisma.InputJsonValue,
      },
    });
  }
}
