import {
  NOTIFICATION_DISPATCH_BATCH_MAX_ITEMS,
  NOTIFICATION_EVENTS,
  type NotificationDispatchPayload,
  type NotificationSnapshot,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { NotificationsRepository } from '../notifications.repository.js';
import type { NotificationsService } from '../notifications.service.js';

/** Минимальный набор полей созданной строки журнала `notifications` для диспетчеризации. */
export interface CreatedNotificationRow {
  id: string;
  seq: bigint;
  user_id: string;
  priority: string;
  kind: string;
  source_id: string;
  conversation_id: string | null;
  conversation_title: string | null;
  message_id: string | null;
  thread_root_id: string | null;
  preview: string | null;
}

/**
 * Единый диспетчер первичных уведомлений в outbox (#1278):
 * - 1 получатель → штатный `notification.dispatch_requested` (доставка и `urgent`-повторы
 *   идут через `DispatchHandler`, 100% совместимость с одиночными сценариями);
 * - > 1 получателя → пакетная проверка DND (`shouldDeliverBatch`), один multi-row
 *   `recordDeliveriesBatch(channel='ws', attempt=0)` в той же транзакции `tx` и эмит
 *   `notification.dispatch_batch` пачками до 200 элементов (вместо N событий в `events`).
 *
 * Возвращает список ID `urgent`-уведомлений из пакетного пути, для которых после коммита `tx`
 * нужно поставить повторы в `UrgentRepeatQueue`.
 */
export async function dispatchCreatedNotifications(opts: {
  tx: TransactionClient;
  created: ReadonlyArray<CreatedNotificationRow>;
  service: Pick<NotificationsService, 'shouldDeliver'> & {
    shouldDeliverBatch?: NotificationsService['shouldDeliverBatch'];
  };
  repo: Partial<Pick<NotificationsRepository, 'recordDeliveriesBatch'>>;
  eventBus: EventBus;
  actorId: string | null;
  actorName: string | null;
  sourceType?: NotificationSnapshot['sourceType'];
  aggregateId: string;
}): Promise<string[]> {
  const { tx, created, service, repo, eventBus, actorId, actorName, sourceType, aggregateId } =
    opts;
  if (created.length === 0) return [];

  // #1142/#1278: DND проверяем одним батчем (фолбэк на `shouldDeliver` для лёгких unit-моков).
  const deliverFlags =
    typeof service.shouldDeliverBatch === 'function'
      ? await service.shouldDeliverBatch(
          created.map((row) => ({ userId: row.user_id, priority: row.priority })),
        )
      : await Promise.all(created.map((row) => service.shouldDeliver(row.user_id, row.priority)));

  const items: NotificationDispatchPayload[] = created.map((row, idx) => ({
    snapshot: {
      notificationId: row.id,
      userId: row.user_id,
      priority: row.priority as NotificationSnapshot['priority'],
      kind: row.kind as NotificationSnapshot['kind'],
      sourceId: row.source_id,
      ...(sourceType ? { sourceType } : {}),
      conversationId: row.conversation_id,
      conversationTitle: row.conversation_title,
      messageId: row.message_id,
      threadRootId: row.thread_root_id,
      preview: row.preview,
      actorName,
      silent: !deliverFlags[idx],
    },
    attempt: 0,
    seq: Number(row.seq),
  }));

  if (items.length === 1) {
    await eventBus.emit(
      tx,
      NOTIFICATION_EVENTS.DISPATCH_REQUESTED,
      items[0]! as unknown as Record<string, unknown>,
      { actorId, aggregateType: 'notification', aggregateId: created[0]!.id },
    );
    return [];
  }

  // Пакетный путь (#1278): фиксируем первичную ws-доставку в той же транзакции `tx` (D6/C11)
  // и пишем в outbox 1 событие на пачку до 200 получателей вместо N одиночных событий.
  if (typeof repo.recordDeliveriesBatch === 'function') {
    await repo.recordDeliveriesBatch(
      created.map((row) => ({ notificationId: row.id, channel: 'ws' as const, attempt: 0 })),
      tx,
    );
  }
  for (let offset = 0; offset < items.length; offset += NOTIFICATION_DISPATCH_BATCH_MAX_ITEMS) {
    const slice = items.slice(offset, offset + NOTIFICATION_DISPATCH_BATCH_MAX_ITEMS);
    await eventBus.emit(
      tx,
      NOTIFICATION_EVENTS.DISPATCH_BATCH,
      { items: slice } as unknown as Record<string, unknown>,
      { actorId, aggregateType: 'notification', aggregateId },
    );
  }

  return created.filter((row) => row.priority === 'urgent').map((row) => row.id);
}
