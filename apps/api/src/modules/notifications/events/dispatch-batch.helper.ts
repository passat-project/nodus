import {
  NOTIFICATION_DISPATCH_BATCH_MAX_ITEMS,
  NOTIFICATION_EVENTS,
  type NotificationBatchRecipient,
  type NotificationBatchSharedSnapshot,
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
  /** seq сообщения-источника (#771): в снимок как `messageSeq`. */
  source_seq?: bigint;
  conversation_id: string | null;
  conversation_title: string | null;
  message_id: string | null;
  thread_root_id: string | null;
  preview: string | null;
  subject_title?: string | null;
}

/**
 * Предвычисляет флаг маскирования `masked` ДО открытия транзакции `txRunner.run` (ADR-0064),
 * чтобы `WebPushPrivacyService.shouldMask` не занимал второе соединение пула поверх активной `tx`
 * (`docs/gotchas/database.md`). При ошибке возвращает `true` (fail-closed).
 */
export async function resolveBatchMasked(
  service: { shouldMask?: NotificationsService['shouldMask'] },
  target: { sourceType: string; sourceId: string; conversationId?: string | null },
): Promise<boolean> {
  if (typeof service.shouldMask !== 'function') return false;
  try {
    return await service.shouldMask({
      source_type: target.sourceType,
      source_id: target.sourceId,
      conversation_id: target.conversationId ?? null,
    });
  } catch {
    return true;
  }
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
    actorRef?: NotificationsService['actorRef'];
  };
  repo: Partial<Pick<NotificationsRepository, 'recordDeliveriesBatch'>>;
  eventBus: EventBus;
  actorId: string | null;
  actorName: string | null;
  sourceType?: NotificationSnapshot['sourceType'];
  /** Предвычисленный ДО `txRunner.run` флаг маскирования по ADR-0064 (W15-12). */
  masked?: boolean;
  /** Момент правки источника (#771): маркер «это событие о правке». */
  sourceUpdatedAt?: string;
  aggregateId: string;
}): Promise<string[]> {
  const {
    tx,
    created,
    service,
    repo,
    eventBus,
    actorId,
    actorName,
    sourceType,
    masked = false,
    sourceUpdatedAt,
    aggregateId,
  } = opts;
  if (created.length === 0) return [];

  // #1142/#1278/#2021: DND, паузу фокуса и категории пушей проверяем одним батчем в активной `tx`.
  const deliverFlags =
    typeof service.shouldDeliverBatch === 'function'
      ? await service.shouldDeliverBatch(
          created.map((row) => ({
            userId: row.user_id,
            priority: row.priority,
            kind: row.kind,
            sourceType: sourceType ?? null,
          })),
          undefined,
          tx,
        )
      : await Promise.all(
          created.map((row) =>
            service.shouldDeliver(
              row.user_id,
              row.priority,
              undefined,
              {
                kind: row.kind,
                sourceType: sourceType ?? null,
              },
              tx,
            ),
          ),
        );

  let resolvedActorName = actorName;
  let actorAvatarUrl: string | null = null;
  if (actorId && typeof service.actorRef === 'function') {
    const ref = await service.actorRef(actorId, tx);
    if (ref) {
      resolvedActorName = actorName ?? ref.displayName;
      actorAvatarUrl = ref.avatarUrl ?? null;
    }
  }

  if (created.length === 1) {
    const row = created[0]!;
    const single: NotificationDispatchPayload = {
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
        ...(row.subject_title ? { subjectTitle: row.subject_title } : {}),
        ...(row.conversation_id !== null && row.source_seq !== undefined
          ? { messageSeq: Number(row.source_seq) }
          : {}),
        ...(sourceUpdatedAt ? { sourceUpdatedAt } : {}),
        actorName: resolvedActorName,
        ...(actorId ? { actorId } : {}),
        ...(actorAvatarUrl ? { actorAvatarUrl } : {}),
        silent: !deliverFlags[0],
        ...(masked ? { masked: true } : {}),
      },
      attempt: 0,
      seq: Number(row.seq),
    };
    await eventBus.emit(
      tx,
      NOTIFICATION_EVENTS.DISPATCH_REQUESTED,
      single as unknown as Record<string, unknown>,
      { actorId, aggregateType: 'notification', aggregateId: row.id },
    );
    return [];
  }

  // Пакетный путь (#1278, #1281): фиксируем первичную ws-доставку в той же транзакции `tx` (D6/C11)
  // и пишем в outbox 1 компактное событие на пачку до 200 получателей вместо N одиночных событий.
  if (typeof repo.recordDeliveriesBatch === 'function') {
    await repo.recordDeliveriesBatch(
      created.map((row) => ({ notificationId: row.id, channel: 'ws' as const, attempt: 0 })),
      tx,
    );
  }

  const shared = extractUniformShared(
    created,
    masked,
    sourceType,
    resolvedActorName,
    actorId,
    actorAvatarUrl,
    sourceUpdatedAt,
  );
  for (let offset = 0; offset < created.length; offset += NOTIFICATION_DISPATCH_BATCH_MAX_ITEMS) {
    const sliceRows = created.slice(offset, offset + NOTIFICATION_DISPATCH_BATCH_MAX_ITEMS);
    const sliceFlags = deliverFlags.slice(offset, offset + NOTIFICATION_DISPATCH_BATCH_MAX_ITEMS);
    const payload = shared
      ? buildCompactBatchPayload(shared, sliceRows, sliceFlags)
      : {
          items: buildLegacyBatchItems(
            sliceRows,
            sliceFlags,
            masked,
            sourceType,
            resolvedActorName,
            actorId,
            actorAvatarUrl,
            sourceUpdatedAt,
          ),
        };
    await eventBus.emit(
      tx,
      NOTIFICATION_EVENTS.DISPATCH_BATCH,
      payload as unknown as Record<string, unknown>,
      { actorId, aggregateType: 'notification', aggregateId },
    );
  }

  return created.filter((row) => row.priority === 'urgent').map((row) => row.id);
}

/** Собирает полный формат `items` для редкого случая разнородных строк в одной пачке. */
function buildLegacyBatchItems(
  rows: ReadonlyArray<CreatedNotificationRow>,
  deliverFlags: ReadonlyArray<boolean>,
  masked: boolean,
  sourceType: NotificationSnapshot['sourceType'] | undefined,
  actorName: string | null,
  actorId: string | null,
  actorAvatarUrl: string | null,
  sourceUpdatedAt: string | undefined,
): NotificationDispatchPayload[] {
  return rows.map((row, idx) => ({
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
      ...(row.subject_title ? { subjectTitle: row.subject_title } : {}),
      ...(row.conversation_id !== null && row.source_seq !== undefined
        ? { messageSeq: Number(row.source_seq) }
        : {}),
      ...(sourceUpdatedAt ? { sourceUpdatedAt } : {}),
      actorName,
      ...(actorId ? { actorId } : {}),
      ...(actorAvatarUrl ? { actorAvatarUrl } : {}),
      silent: !deliverFlags[idx],
      ...(masked ? { masked: true } : {}),
    },
    attempt: 0,
    seq: Number(row.seq),
  }));
}

/**
 * Выделяет общие поля источника/сообщения, если все строки пачки однородны (#1281).
 * При разнородных строках возвращает `null`, откатываясь на полный формат `items`.
 */
function extractUniformShared(
  created: ReadonlyArray<CreatedNotificationRow>,
  masked: boolean,
  sourceType: NotificationSnapshot['sourceType'] | undefined,
  actorName: string | null,
  actorId: string | null,
  actorAvatarUrl: string | null,
  sourceUpdatedAt: string | undefined,
): NotificationBatchSharedSnapshot | null {
  const first = created[0];
  if (!first) return null;
  for (let i = 1; i < created.length; i += 1) {
    const row = created[i]!;
    if (
      row.source_id !== first.source_id ||
      row.conversation_id !== first.conversation_id ||
      row.conversation_title !== first.conversation_title ||
      row.message_id !== first.message_id ||
      row.thread_root_id !== first.thread_root_id ||
      row.preview !== first.preview ||
      row.subject_title !== first.subject_title ||
      row.source_seq !== first.source_seq
    ) {
      return null;
    }
  }
  return {
    sourceId: first.source_id,
    ...(sourceType ? { sourceType } : {}),
    conversationId: first.conversation_id,
    conversationTitle: first.conversation_title,
    messageId: first.message_id,
    threadRootId: first.thread_root_id,
    preview: first.preview,
    ...(first.subject_title ? { subjectTitle: first.subject_title } : {}),
    ...(first.conversation_id !== null && first.source_seq !== undefined
      ? { messageSeq: Number(first.source_seq) }
      : {}),
    ...(sourceUpdatedAt ? { sourceUpdatedAt } : {}),
    actorName,
    ...(actorId ? { actorId } : {}),
    ...(actorAvatarUrl ? { actorAvatarUrl } : {}),
    ...(masked ? { masked: true } : {}),
  };
}

/** Формирует компактный payload `notification.dispatch_batch` (экономия ~5–6× в Redis и Postgres, #1281). */
function buildCompactBatchPayload(
  shared: NotificationBatchSharedSnapshot,
  rows: ReadonlyArray<CreatedNotificationRow>,
  deliverFlags: ReadonlyArray<boolean>,
): { shared: NotificationBatchSharedSnapshot; recipients: NotificationBatchRecipient[] } {
  const recipients: NotificationBatchRecipient[] = rows.map((row, idx) => ({
    notificationId: row.id,
    userId: row.user_id,
    priority: row.priority as NotificationBatchRecipient['priority'],
    kind: row.kind as NotificationBatchRecipient['kind'],
    seq: Number(row.seq),
    ...(!deliverFlags[idx] ? { silent: true } : {}),
  }));
  return { shared, recipients };
}
