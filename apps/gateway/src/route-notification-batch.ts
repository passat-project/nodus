import type { Server } from 'socket.io';
import {
  NOTIFICATION_DISPATCH_BATCH_MAX_ITEMS,
  NOTIFICATION_EVENTS,
  type RealtimeEnvelope,
} from '@nodus/contracts';

import { userRoom } from './rooms.ts';

/**
 * Разворачивает пакет `notification.dispatch_batch` (#1278, #1281) в одиночные
 * клиентские `notification.dispatch_requested` по комнатам `user:{userId}`.
 * Поддерживает компактный формат (`shared` + `recipients`) и legacy (`items`)
 * для бесшовного rolling-обновления без потери событий в буфере Redis Stream.
 */
export function routeNotificationDispatchBatch(
  io: Server,
  envelope: RealtimeEnvelope,
  payload: Record<string, unknown>,
  stripServiceFields: (env: RealtimeEnvelope, raw: Record<string, unknown>) => RealtimeEnvelope,
): void {
  if (isPlainRecord(payload.shared) && Array.isArray(payload.recipients)) {
    routeCompactBatch(io, envelope, payload.shared, payload.recipients, stripServiceFields);
    return;
  }

  const items = Array.isArray(payload.items) ? payload.items : [];
  const limit = Math.min(items.length, NOTIFICATION_DISPATCH_BATCH_MAX_ITEMS);
  if (items.length > NOTIFICATION_DISPATCH_BATCH_MAX_ITEMS) {
    console.warn(
      `[gateway] notification.dispatch_batch truncated: ${items.length} > ${NOTIFICATION_DISPATCH_BATCH_MAX_ITEMS}`,
    );
  }
  for (let i = 0; i < limit; i += 1) {
    const item = items[i];
    if (!isPlainRecord(item)) continue;
    const rawSnap = item.snapshot;
    if (!isPlainRecord(rawSnap)) continue;
    const target = typeof rawSnap.userId === 'string' ? rawSnap.userId : null;
    if (!target) continue;
    const single = stripServiceFields(
      { ...envelope, type: NOTIFICATION_EVENTS.DISPATCH_REQUESTED, payload: item },
      item,
    );
    io.to(userRoom(target)).emit(NOTIFICATION_EVENTS.DISPATCH_REQUESTED, single);
  }
}

/** Разворачивает компактный формат `{ shared, recipients }` без дублирования превью/заголовков. */
function routeCompactBatch(
  io: Server,
  envelope: RealtimeEnvelope,
  sharedRaw: Record<string, unknown>,
  recipients: unknown[],
  stripServiceFields: (env: RealtimeEnvelope, raw: Record<string, unknown>) => RealtimeEnvelope,
): void {
  const limit = Math.min(recipients.length, NOTIFICATION_DISPATCH_BATCH_MAX_ITEMS);
  if (recipients.length > NOTIFICATION_DISPATCH_BATCH_MAX_ITEMS) {
    console.warn(
      `[gateway] notification.dispatch_batch truncated: ${recipients.length} > ${NOTIFICATION_DISPATCH_BATCH_MAX_ITEMS}`,
    );
  }
  // Убираем возможные служебные поля адресации из `shared` один раз до цикла.
  const sharedClean = { ...sharedRaw };
  delete sharedClean.audience;
  delete sharedClean.deciderIds;
  delete sharedClean.participantIds;

  for (let i = 0; i < limit; i += 1) {
    const rec = recipients[i];
    if (!isPlainRecord(rec)) continue;
    const target = typeof rec.userId === 'string' ? rec.userId : null;
    const notificationId = typeof rec.notificationId === 'string' ? rec.notificationId : null;
    const seq = typeof rec.seq === 'number' ? rec.seq : null;
    if (!target || !notificationId || seq === null) continue;

    const entry: Record<string, unknown> = {
      snapshot: {
        ...sharedClean,
        notificationId,
        userId: target,
        priority: rec.priority,
        kind: rec.kind,
        silent: rec.silent === true,
      },
      attempt: typeof rec.attempt === 'number' ? rec.attempt : 0,
      seq,
    };
    const single = stripServiceFields(
      { ...envelope, type: NOTIFICATION_EVENTS.DISPATCH_REQUESTED, payload: entry },
      entry,
    );
    io.to(userRoom(target)).emit(NOTIFICATION_EVENTS.DISPATCH_REQUESTED, single);
  }
}

/** Проверяет, что значение — обычный JSON-объект (не null и не массив). */
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
