import { Injectable } from '@nestjs/common';
import {
  CHAT_EVENTS,
  NOTIFICATION_EVENTS,
  type DomainEvent,
  type DomainEventHandler,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { NotificationsReactionsRepository } from '../notifications-reactions.repository.js';

interface ReactionRemovedPayload {
  conversationId: string;
  messageId: string;
  emoji: string;
  userId: string;
  messageAuthorId?: string;
}

interface ReactionsReadPayload {
  conversationId: string;
  userId: string;
  messageIds?: string[];
  all?: boolean;
  threadRootId?: string | null;
}

interface MentionsReadPayload {
  conversationId: string;
  userId: string;
  threadRootId?: string | null;
}

/**
 * Подписчик `chat.reaction_removed` (#1845): при снятии реакции до прочтения
 * удаляет непрочитанное уведомление `chat.reaction` и синхронизирует бейдж колокольчика,
 * чтобы Web Push после grace-period не улетел «призраком».
 */
@Injectable()
export class ReactionRemovedHandler implements DomainEventHandler<ReactionRemovedPayload> {
  static readonly eventType = CHAT_EVENTS.REACTION_REMOVED;

  constructor(
    private readonly reactionsRepo: NotificationsReactionsRepository,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly featureFlags: FeatureFlagService,
  ) {}

  async handle(event: DomainEvent<ReactionRemovedPayload>): Promise<void> {
    if (!(await this.featureFlags.isEnabled('notifications'))) return;
    const { conversationId, messageId, emoji, userId, messageAuthorId } = event.payload ?? {};
    if (!conversationId || !messageId || !emoji || !userId || !messageAuthorId) return;
    if (messageAuthorId === userId) return;

    await this.txRunner.run(async (tx) => {
      const removedIds = await this.reactionsRepo.deleteUnreadReaction(
        messageAuthorId,
        messageId,
        userId,
        emoji,
        tx,
      );
      if (removedIds.length === 0) return;
      await this.eventBus.emit(
        tx,
        NOTIFICATION_EVENTS.READ,
        {
          userId: messageAuthorId,
          sourceType: 'conversation',
          sourceId: conversationId,
          notificationIds: removedIds,
        },
        { actorId: userId, aggregateType: 'notification', aggregateId: conversationId },
      );
    });
  }
}

/**
 * Подписчик `chat.reactions_read` (#1845): когда автор увидел сообщение с реакцией
 * в вьюпорте или нажал ПКМ «Отметить все реакции прочитанными», гасит соответствующие
 * строки `chat.reaction` в журнале уведомлений и рассылает `notification.read`.
 */
@Injectable()
export class ReactionsReadHandler implements DomainEventHandler<ReactionsReadPayload> {
  static readonly eventType = CHAT_EVENTS.REACTIONS_READ;

  constructor(
    private readonly reactionsRepo: NotificationsReactionsRepository,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly featureFlags: FeatureFlagService,
  ) {}

  async handle(event: DomainEvent<ReactionsReadPayload>): Promise<void> {
    if (!(await this.featureFlags.isEnabled('notifications'))) return;
    const { conversationId, userId, messageIds, all, threadRootId } = event.payload ?? {};
    if (!conversationId || !userId) return;

    await this.txRunner.run(async (tx) => {
      const readIds = await this.reactionsRepo.markReactionsRead(
        userId,
        conversationId,
        { messageIds, all, threadRootId: threadRootId ?? null },
        tx,
      );
      if (readIds.length === 0) return;
      await this.eventBus.emit(
        tx,
        NOTIFICATION_EVENTS.READ,
        {
          userId,
          sourceType: 'conversation',
          sourceId: conversationId,
          notificationIds: readIds,
        },
        { actorId: userId, aggregateType: 'notification', aggregateId: conversationId },
      );
    });
  }
}

/**
 * Подписчик `chat.mentions_read` (#1845): при ПКМ «Отметить все упоминания прочитанными»
 * гасит непрочитанные `chat.mention` этой беседы в журнале колокольчика.
 */
@Injectable()
export class MentionsReadHandler implements DomainEventHandler<MentionsReadPayload> {
  static readonly eventType = CHAT_EVENTS.MENTIONS_READ;

  constructor(
    private readonly reactionsRepo: NotificationsReactionsRepository,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly featureFlags: FeatureFlagService,
  ) {}

  async handle(event: DomainEvent<MentionsReadPayload>): Promise<void> {
    if (!(await this.featureFlags.isEnabled('notifications'))) return;
    const { conversationId, userId, threadRootId } = event.payload ?? {};
    if (!conversationId || !userId) return;

    await this.txRunner.run(async (tx) => {
      const readIds = await this.reactionsRepo.markMentionsRead(
        userId,
        conversationId,
        threadRootId ?? null,
        tx,
      );
      if (readIds.length === 0) return;
      await this.eventBus.emit(
        tx,
        NOTIFICATION_EVENTS.READ,
        {
          userId,
          sourceType: 'conversation',
          sourceId: conversationId,
          notificationIds: readIds,
        },
        { actorId: userId, aggregateType: 'notification', aggregateId: conversationId },
      );
    });
  }
}
