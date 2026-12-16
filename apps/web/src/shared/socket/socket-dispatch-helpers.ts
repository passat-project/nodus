import {
  chatMessageSentPayloadSchema,
  notificationSourceSchema,
  type RealtimeEnvelope,
} from '@nodus/contracts';

import { notificationDispatched, notificationRead } from './notification-bridge.js';

/**
 * Дедуп доставки `chat.message_sent` (gateway fanout шлёт событие и в conv-комнату,
 * и в user-комнаты участников — at-least-once): клиент в открытой беседе
 * получает ОДНО сообщение дважды; без дедупа каждый канал всплытия
 * срабатывал бы на каждую копию (2 попапа оболочки, 2 тоста, 2 flash).
 * Порядок вставки Set = очередь; старейший выпадает за пределами лимита.
 */
const deliveredMessageIds = new Set<string>();
const DELIVERED_LIMIT = 500;

/** Первая ли это доставка `message_sent` (экспорт — для юнит-теста дедупа). */
export function isFirstDelivery(payload: unknown): boolean {
  const parsed = chatMessageSentPayloadSchema.safeParse(payload);
  if (!parsed.success || !parsed.data.message) return true; // мусор — гейты ниже молчат
  const id = parsed.data.message.id;
  if (deliveredMessageIds.has(id)) return false;
  deliveredMessageIds.add(id);
  if (deliveredMessageIds.size > DELIVERED_LIMIT) {
    const oldest = deliveredMessageIds.values().next().value;
    if (oldest) deliveredMessageIds.delete(oldest);
  }
  return true;
}

/** Будила журнала (#100): тосты/гашение — через мост в фичу. */
export function dispatchNotification(envelope: RealtimeEnvelope): void {
  const payload = (envelope.payload ?? {}) as Record<string, unknown>;
  if (envelope.type === 'notification.dispatch_requested') {
    const snapshot = payload.snapshot as Record<string, unknown> | null;
    if (snapshot && typeof snapshot.notificationId === 'string') {
      notificationDispatched(
        snapshot as never,
        typeof payload.attempt === 'number' ? payload.attempt : 0,
      );
    }
    return;
  }
  if (envelope.type === 'notification.read') {
    if (typeof payload.userId === 'string') {
      const ids = Array.isArray(payload.notificationIds)
        ? payload.notificationIds.filter((id): id is string => typeof id === 'string')
        : null;
      const parsedSourceType = notificationSourceSchema.safeParse(payload.sourceType);
      notificationRead(
        payload.userId,
        (payload.sourceId as string | null) ?? null,
        ids,
        parsedSourceType.success ? parsedSourceType.data : undefined,
      );
    }
  }
}
