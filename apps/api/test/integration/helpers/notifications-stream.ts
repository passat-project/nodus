import {
  DOMAIN_EVENTS_STREAM,
  realtimeEnvelopeSchema,
  type RealtimeEnvelope,
} from '@nodus/contracts';
import type { Redis } from 'ioredis';

/**
 * Находит в Redis Stream `nodus:domain:events` первый envelope заданного типа
 * уведомлений для указанного пользователя (поддерживает разворот компактного и
 * legacy `notification.dispatch_batch`, #1278, #1281).
 */
export async function findNotificationEnvelopeInStream(
  redis: Redis,
  type: string,
  userId: string,
  attempt?: number,
): Promise<{ id: string; envelope: RealtimeEnvelope } | null> {
  let cursor = '-';
  for (;;) {
    const batch = (await redis.xrange(DOMAIN_EVENTS_STREAM, cursor, '+', 'COUNT', 200)) as [
      string,
      string[],
    ][];
    if (batch.length === 0) return null;
    for (const [id, fields] of batch) {
      const raw = fields[fields.indexOf('envelope') + 1];
      if (!raw) continue;
      const envelope = realtimeEnvelopeSchema.parse(JSON.parse(raw));
      if (
        type === 'notification.dispatch_requested' &&
        envelope.type === 'notification.dispatch_batch'
      ) {
        const matched = matchFromDispatchBatch(envelope, userId, attempt);
        if (matched) return { id, envelope: { ...envelope, type, payload: matched } };
        continue;
      }
      if (envelope.type !== type) continue;
      const payload = envelope.payload as Record<string, unknown>;
      const snapshot = payload.snapshot as Record<string, unknown> | undefined;
      const target = (payload.userId as string) ?? snapshot?.userId;
      if (target !== userId) continue;
      if (attempt !== undefined && payload.attempt !== attempt) continue;
      return { id, envelope };
    }
    const lastId = batch[batch.length - 1]![0];
    if (batch.length < 200) return null;
    cursor = `(${lastId}`;
  }
}

/** Извлекает payload получателя из компактного `{ shared, recipients }` или legacy `{ items }` пакета. */
function matchFromDispatchBatch(
  envelope: RealtimeEnvelope,
  userId: string,
  attempt?: number,
): Record<string, unknown> | null {
  const payload = envelope.payload as {
    shared?: Record<string, unknown>;
    recipients?: Array<Record<string, unknown>>;
    items?: Array<Record<string, unknown>>;
  };
  if (payload.shared && Array.isArray(payload.recipients)) {
    for (const rec of payload.recipients) {
      if (rec.userId !== userId) continue;
      const recAttempt = typeof rec.attempt === 'number' ? rec.attempt : 0;
      if (attempt !== undefined && recAttempt !== attempt) continue;
      return {
        snapshot: {
          ...payload.shared,
          notificationId: rec.notificationId,
          userId: rec.userId,
          priority: rec.priority,
          kind: rec.kind,
          silent: rec.silent === true,
        },
        attempt: recAttempt,
        seq: rec.seq,
      };
    }
    return null;
  }
  for (const entry of payload.items ?? []) {
    const snap = entry.snapshot as Record<string, unknown> | undefined;
    if (snap?.userId !== userId) continue;
    if (attempt !== undefined && entry.attempt !== attempt) continue;
    return entry;
  }
  return null;
}
