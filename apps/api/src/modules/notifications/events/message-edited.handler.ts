import { Injectable, Optional } from '@nestjs/common';
import type { DomainEvent, DomainEventHandler } from '@nodus/contracts';

import { EventBus } from '../../../core/events/event-bus.js';
import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { PinoLogger } from 'nestjs-pino';
import { NotificationsRepository } from '../notifications.repository.js';
import { NotificationsService } from '../notifications.service.js';
import { UrgentRepeatQueue } from '../urgent-repeat.queue.js';
import { dispatchCreatedNotifications, resolveBatchMasked } from './dispatch-batch.helper.js';

interface MessageEditedPayload {
  conversationId?: string;
  messageId?: string;
  authorId?: string;
  text?: string;
  /** Формат текста после правки (#720, ADR-0063). */
  textFormat?: string;
  seq?: number;
  /** Момент правки (#771): прочитанное после него не уведомляем. */
  editedAt?: string;
  /** Ответ треда (#974): правка уходит только наблюдателям обсуждения. */
  threadRootId?: string | null;
  /** Дифф упоминаний правки (#239): пусто у событий до #239. */
  mentionedUserIds?: string[];
  previousMentionedUserIds?: string[];
  previousMentionedAll?: boolean;
  directMentionedUserIds?: string[];
  /** Тихое системное обновление (дописывание пачки файлов задачи, #495): уведомления не шлём. */
  silent?: boolean;
  /** Осознанная правка с колокольчиком «Уведомить прочитавших» (#1624). */
  notifyReaders?: boolean;
}

/**
 * Подписчик `chat.message_edited` (#189: правка прилетает в центр — счётчик
 * в чате меняется, журнал показывает то же): всем членам беседы кроме
 * редактора, приоритет из таблицы KIND_PRIORITY. Идемпотентность — дедуп
 * (event_id, user_id); payload
 * старой формы (без authorId, до #189) пропускается с журналом — событие
 * помечается опубликованным, ретраев не требуется.
 */
@Injectable()
export class MessageEditedHandler implements DomainEventHandler<MessageEditedPayload> {
  static readonly eventType = 'chat.message_edited';

  constructor(
    private readonly service: NotificationsService,
    private readonly repo: NotificationsRepository,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly featureFlags: FeatureFlagService,
    private readonly logger: PinoLogger,
    @Optional() private readonly repeats?: UrgentRepeatQueue,
  ) {
    this.logger.setContext(MessageEditedHandler.name);
  }

  async handle(event: DomainEvent<MessageEditedPayload>): Promise<void> {
    if (!(await this.featureFlags.isEnabled('notifications'))) return;
    const payload = event.payload;
    if (payload?.silent) return;
    if (!payload?.conversationId || !payload.messageId) return;
    if (!payload.authorId || payload.seq === undefined) {
      this.logger.debug({ eventId: event.id }, 'message_edited: legacy payload skipped');
      return;
    }

    const state = await this.service.conversationState(payload.conversationId);
    if (!state) return; // беседа исчезла — журналимое событие потеряло источник
    // #974/#1624: правка ответа в обсуждении — только наблюдателям треда с
    // изолированными курсорами из `thread_reads`; правка ленты — всем членам беседы.
    const [watchers, threadCursors] = payload.threadRootId
      ? await Promise.all([
          this.service.threadWatcherIds(payload.threadRootId),
          typeof this.service.threadReadCursors === 'function'
            ? this.service.threadReadCursors(payload.threadRootId)
            : Promise.resolve(undefined),
        ])
      : [[], undefined];
    const inserts = this.service.buildInsertsFromEditedEvent(
      {
        id: event.id,
        payload: {
          conversationId: payload.conversationId,
          messageId: payload.messageId,
          authorId: payload.authorId,
          text: payload.text ?? '',
          ...(payload.textFormat ? { textFormat: payload.textFormat } : {}),
          seq: payload.seq,
          ...(payload.editedAt ? { editedAt: payload.editedAt } : {}),
          threadRootId: payload.threadRootId ?? null,
          mentionedUserIds: payload.mentionedUserIds ?? [],
          previousMentionedUserIds: payload.previousMentionedUserIds ?? [],
          previousMentionedAll: payload.previousMentionedAll ?? false,
          directMentionedUserIds: payload.directMentionedUserIds ?? [],
          ...(payload.notifyReaders === true ? { notifyReaders: true } : {}),
        },
      },
      state,
      watchers,
      threadCursors,
    );
    if (inserts.length === 0) return;
    const [actorName, masked] = await Promise.all([
      this.service.actorName(payload.authorId),
      resolveBatchMasked(this.service, {
        sourceType: 'conversation',
        sourceId: payload.conversationId,
        conversationId: payload.conversationId,
      }),
    ]);

    const urgentIds = await this.txRunner.run(async (tx) => {
      const created = await this.repo.createFromEvent(inserts, tx);
      if (created.length === 0) {
        this.logger.debug({ eventId: event.id }, 'message_edited: all duplicates skipped');
        return [];
      }
      return dispatchCreatedNotifications({
        tx,
        created,
        service: this.service,
        repo: this.repo,
        eventBus: this.eventBus,
        actorId: payload.authorId!,
        actorName,
        masked,
        sourceUpdatedAt: payload.editedAt,
        aggregateId: payload.messageId!,
      });
    });
    for (const notificationId of urgentIds) {
      await this.repeats?.enqueue(notificationId);
    }
  }
}
