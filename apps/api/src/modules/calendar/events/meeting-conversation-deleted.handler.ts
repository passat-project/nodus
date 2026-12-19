import { Injectable } from '@nestjs/common';
import { CHAT_EVENTS, type DomainEvent, type DomainEventHandler } from '@nodus/contracts';

import { MeetingsRepository } from '../meetings/meetings.repository.js';

interface ConversationDeletedPayload {
  conversationId?: string;
}

/**
 * Очистка ссылки `calendar_events.conversation_id` при полном удалении беседы
 * администратором (#1688): выполняется безусловно (даже при выключенном флаге
 * `calendar`), чтобы в серии встреч не оставался висячий указатель на удалённый чат.
 */
@Injectable()
export class MeetingConversationDeletedHandler implements DomainEventHandler<ConversationDeletedPayload> {
  static readonly eventType = CHAT_EVENTS.CONVERSATION_DELETED;

  constructor(private readonly meetingsRepo: MeetingsRepository) {}

  async handle(event: DomainEvent<ConversationDeletedPayload>): Promise<void> {
    const conversationId = event.payload.conversationId;
    if (typeof conversationId !== 'string') return;
    await this.meetingsRepo.clearConversationId(conversationId);
  }
}
