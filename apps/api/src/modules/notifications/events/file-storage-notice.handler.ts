import { randomUUID } from 'node:crypto';
import { Injectable, Optional } from '@nestjs/common';
import {
  FILE_EVENTS,
  NOTIFICATION_EVENTS,
  ui,
  type DomainEvent,
  type FileStorageNoticePayload,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { KIND_PRIORITY } from '../priority-resolver.js';
import { NotificationsRepository } from '../notifications.repository.js';
import { NotificationsService } from '../notifications.service.js';

/**
 * Уведомление сотруднику от администратора хранилища (#1238):
 * `file.storage_notice` создаёт спокойное системное уведомление с просьбой
 * проверить и почистить крупные вложения. Журнал + `dispatch_requested` в одной tx.
 */
@Injectable()
export class FileStorageNoticeHandler {
  static readonly eventType = FILE_EVENTS.STORAGE_NOTICE;

  constructor(
    private readonly repo: NotificationsRepository,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly featureFlags: FeatureFlagService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  async handle(event: DomainEvent<FileStorageNoticePayload>): Promise<void> {
    if (!(await this.featureFlags.isEnabled('notifications'))) return;
    const payload = event.payload;
    if (!payload?.targetUserId) return;

    const subjectTitle = ui.notifications.kindTitles['file.storage_notice'];
    const preview = payload.note?.trim()
      ? payload.note.trim().slice(0, 280)
      : 'Администратор просит проверить и очистить крупные вложения в чатах';

    // Предвычисляем гейт доставки ДО открытия транзакции `txRunner.run` (без вложенного пула, #2021).
    const deliver = this.notifications
      ? await this.notifications.shouldDeliver(
          payload.targetUserId,
          KIND_PRIORITY['file.storage_notice'],
          undefined,
          { kind: 'file.storage_notice', sourceType: 'storage' },
        )
      : true;

    await this.txRunner.run(async (tx) => {
      const created = await this.repo.createFromEvent(
        [
          {
            id: randomUUID(),
            user_id: payload.targetUserId,
            priority: KIND_PRIORITY['file.storage_notice'],
            kind: 'file.storage_notice',
            source_type: 'storage',
            source_id: payload.targetUserId,
            source_seq: 0n,
            actor_id: null,
            preview,
            subject_title: subjectTitle,
            urgent_text: null,
            conversation_id: null,
            conversation_title: null,
            message_id: null,
            thread_root_id: null,
            event_id: event.id,
          },
        ],
        tx,
      );
      for (const row of created) {
        await this.eventBus.emit(
          tx,
          NOTIFICATION_EVENTS.DISPATCH_REQUESTED,
          {
            snapshot: {
              notificationId: row.id,
              userId: row.user_id,
              priority: row.priority,
              kind: row.kind,
              sourceId: row.source_id,
              sourceType: 'storage',
              conversationId: null,
              conversationTitle: null,
              messageId: null,
              threadRootId: null,
              preview: row.preview,
              subjectTitle,
              actorName: null,
              silent: !deliver,
            },
            attempt: 0,
            seq: Number(row.seq),
          },
          { actorId: event.actorId ?? null, aggregateType: 'notification', aggregateId: row.id },
        );
      }
    });
  }
}
