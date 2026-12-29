import { Injectable, Optional } from '@nestjs/common';
import { CHAT_SYSTEM_AUTHOR_ID, type DomainEvent, type DomainEventHandler } from '@nodus/contracts';

import { EventBus } from '../../../core/events/event-bus.js';
import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { PinoLogger } from 'nestjs-pino';
import { NotificationsRepository } from '../notifications.repository.js';
import { NotificationsService } from '../notifications.service.js';
import { UrgentRepeatQueue } from '../urgent-repeat.queue.js';
import { dispatchCreatedNotifications, resolveBatchMasked } from './dispatch-batch.helper.js';

interface MessageSentPayload {
  conversationId: string;
  messageId: string;
  seq: number;
  authorId: string;
  threadRootId: string | null;
  urgent: boolean;
  mentionedUserIds?: string[];
  masked?: boolean;
  message?: { kind?: string; text?: string; author?: { displayName?: string } } | null;
}

/**
 * Подписчик `chat.message_sent` (#100, ADR-0016): резолвит приоритеты
 * адресатов (таблица KIND_PRIORITY), пишет журнал и эмитит
 * `notification.dispatch_requested`
 * в одной транзакции — WS-фанут расходится штатным конвейером (I3: чат не
 * знает про уведомления, связность — событие). Идемпотентность: дедуп
 * (event_id, user_id) в БД — повторная доставка события (outbox redelivery)
 * создаёт 0 строк и не эмитит (D4). Ответ автора сообщения останавливает
 * его срочные повторы в беседе (C3: ответ = стоп).
 */
@Injectable()
export class MessageSentHandler implements DomainEventHandler<MessageSentPayload> {
  static readonly eventType = 'chat.message_sent';

  constructor(
    private readonly service: NotificationsService,
    private readonly repo: NotificationsRepository,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly featureFlags: FeatureFlagService,
    private readonly logger: PinoLogger,
    @Optional() private readonly repeats?: UrgentRepeatQueue,
  ) {
    this.logger.setContext(MessageSentHandler.name);
  }

  async handle(event: DomainEvent<MessageSentPayload>): Promise<void> {
    if (!(await this.featureFlags.isEnabled('notifications'))) return;
    const payload = event.payload;
    if (!payload?.conversationId || !payload?.messageId) return;
    // Системные логи (`kind='system'`) и служебные блоки (`task_transition`,
    // `letter_transition`, `task_action`, `task_press`, `step_message`) не
    // дублируют уведомления в колокольчик/Web Push и не сбрасывают повторы (#733).
    const kind = payload.message?.kind;
    if (
      payload.authorId === CHAT_SYSTEM_AUTHOR_ID ||
      (kind && kind !== 'text' && kind !== 'poll')
    ) {
      return;
    }

    // Ответ автора = стоп его срочных повторов в этой беседе (C3).
    await this.repo.stopRepeats(payload.authorId, { conversationId: payload.conversationId });

    const state = await this.service.conversationState(payload.conversationId);
    if (!state) return; // беседа исчезла — журналимое событие потеряло источник
    const [watchers, threadCursors] =
      payload.threadRootId !== null
        ? await Promise.all([
            this.service.threadWatcherIds(payload.threadRootId),
            typeof this.service.threadReadCursors === 'function'
              ? this.service.threadReadCursors(payload.threadRootId)
              : Promise.resolve(undefined),
          ])
        : [[], undefined];
    const inserts = this.service.buildInsertsFromMessageEvent(
      {
        id: event.id,
        payload: {
          ...payload,
          mentionedUserIds: payload.mentionedUserIds ?? [],
          urgent: payload.urgent ?? false,
        },
      },
      state,
      watchers,
      ...(threadCursors ? [threadCursors] : []),
    );
    if (inserts.length === 0) return;
    const masked =
      payload.masked === true ||
      (await resolveBatchMasked(this.service, {
        sourceType: 'conversation',
        sourceId: payload.conversationId,
        conversationId: payload.conversationId,
      }));

    const urgentIds = await this.txRunner.run(async (tx) => {
      const created = await this.repo.createFromEvent(inserts, tx);
      if (created.length === 0) {
        this.logger.debug({ eventId: event.id }, 'message_sent: all duplicates skipped');
        return [];
      }
      return dispatchCreatedNotifications({
        tx,
        created,
        service: this.service,
        repo: this.repo,
        eventBus: this.eventBus,
        actorId: payload.authorId,
        actorName: payload.message?.author?.displayName ?? null,
        masked,
        aggregateId: payload.messageId,
      });
    });
    // Повторы срочных из пакетного пути ставим после коммита tx одним батчем (#1431).
    if (urgentIds.length > 0 && this.repeats) {
      if (typeof this.repeats.enqueueMany === 'function') {
        await this.repeats.enqueueMany(urgentIds);
      } else {
        await Promise.all(urgentIds.map((id) => this.repeats!.enqueue(id)));
      }
    }
  }
}
