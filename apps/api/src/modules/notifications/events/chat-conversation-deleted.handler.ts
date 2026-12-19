import { Injectable } from '@nestjs/common';
import { CHAT_EVENTS, type DomainEvent, type DomainEventHandler } from '@nodus/contracts';

import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { NotificationsService } from '../notifications.service.js';

interface ConversationDeletedPayload {
  conversationId?: string;
}

/**
 * Подписчик `chat.conversation_deleted` (#1688): после полного удаления беседы
 * администратором все уведомления с `source_type = 'conversation'` и её ID
 * удаляются у всех прежних участников (аналог `letter_deleted`/`task_deleted`).
 */
@Injectable()
export class ChatConversationDeletedNotifyHandler implements DomainEventHandler<ConversationDeletedPayload> {
  static readonly eventType = CHAT_EVENTS.CONVERSATION_DELETED;

  constructor(
    private readonly service: NotificationsService,
    private readonly featureFlags: FeatureFlagService,
  ) {}

  async handle(event: DomainEvent<ConversationDeletedPayload>): Promise<void> {
    if (!(await this.featureFlags.isEnabled('notifications'))) return;
    const conversationId = event.payload.conversationId;
    if (typeof conversationId !== 'string') return;
    await this.service.purgeBySource('conversation', conversationId);
  }
}
