import { Injectable } from '@nestjs/common';
import { CHAT_EVENTS, type DomainEvent, type DomainEventHandler } from '@nodus/contracts';

import { MessagesRepository } from '../messages/messages.repository.js';
import { VoiceTranscribeQueue } from './voice-transcribe.queue.js';
import { VoiceTranscribeService } from './voice-transcribe.service.js';

interface MessageSentVoicePayload {
  conversationId: string;
  messageId: string;
}

/**
 * Слушатель `chat.message_sent` (#1241): ставит в очередь BullMQ `voice-transcribe`
 * голосовые вложения, помеченные как `pending` в транзакции отправки.
 * Outbox-подписка (как в `MessageLinksPreviewHandler`) гарантирует постановку задачи
 * даже при рестарте API между коммитом транзакции и записью в Redis.
 */
@Injectable()
export class VoiceTranscribeOnSentHandler implements DomainEventHandler<MessageSentVoicePayload> {
  static readonly eventType = CHAT_EVENTS.MESSAGE_SENT;

  constructor(
    private readonly messages: MessagesRepository,
    private readonly service: VoiceTranscribeService,
    private readonly queue: VoiceTranscribeQueue,
  ) {}

  async handle(event: DomainEvent<MessageSentVoicePayload>): Promise<void> {
    if (!this.service.isAvailable()) return;
    const messageId = event.payload?.messageId;
    const conversationId = event.payload?.conversationId;
    if (!messageId) return;
    if (conversationId && (await this.service.isConversationConfidential(conversationId))) {
      return;
    }

    const attachments = await this.messages.attachmentsFor([messageId]);
    for (const att of attachments) {
      if (att.kind === 'voice' && att.transcriptStatus === 'pending') {
        await this.queue.enqueue(att.id, att.fileId);
      }
    }
  }
}
