import { Injectable } from '@nestjs/common';
import { CHAT_EVENTS, type VoiceListenedResult } from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { ConversationsRepository } from '../conversations/conversations.repository.js';
import { MessagesRepository } from '../messages/messages.repository.js';
import { VoiceListenRepository } from './voice-listen.repository.js';

/**
 * Сервис отметки прослушивания голосового сообщения (#1172):
 * проверяет членство в беседе (нечлен → 404, I8), существование живого
 * сообщения с голосовым вложением и идемпотентно фиксирует отметку + событие
 * `chat.voice_listened` в outbox в одной транзакции (I9).
 */
@Injectable()
export class VoiceListenService {
  constructor(
    private readonly conversations: ConversationsRepository,
    private readonly messages: MessagesRepository,
    private readonly listens: VoiceListenRepository,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
  ) {}

  /** Пометить голосовое сообщение беседы прослушанным текущим пользователем. */
  async markListened(
    userId: string,
    conversationId: string,
    messageId: string,
  ): Promise<VoiceListenedResult> {
    const member = await this.conversations.findMembership(conversationId, userId);
    if (!member) {
      throw DomainException.notFound('Conversation not found');
    }

    const message = await this.messages.findByIdInConversation(conversationId, messageId);
    if (!message || message.deletedAt !== null || message.obliterated) {
      throw DomainException.notFound('Message not found');
    }

    const attachments = await this.messages.attachmentsFor([message.id]);
    const hasVoice = attachments.some((attachment) => attachment.kind === 'voice');
    if (!hasVoice) {
      throw DomainException.notFound('Voice attachment not found');
    }

    // Свои голосовые считаются прослушанными автором по умолчанию — лишнюю
    // строку в таблицу и событие не пишем.
    if (message.authorId === userId) {
      return { messageId: message.id, listened: true };
    }

    await this.txRunner.run(async (tx) => {
      const inserted = await this.listens.markListened(message.id, userId, tx);
      if (inserted) {
        await this.eventBus.emit(
          tx,
          CHAT_EVENTS.VOICE_LISTENED,
          { userId, conversationId, messageId: message.id },
          { actorId: userId, aggregateType: 'conversation', aggregateId: conversationId },
        );
      }
    });

    return { messageId: message.id, listened: true };
  }
}
