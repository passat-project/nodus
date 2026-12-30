import { Inject, Injectable, Optional } from '@nestjs/common';
import { CHAT_EVENTS, type VoiceListenedResult } from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  PROJECT_CHAT_READER,
  type ProjectChatReader,
} from '../../projects/ports/project-reader.port.js';
import { TASK_CHAT_READER, type TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import { ConversationsRepository } from '../conversations/conversations.repository.js';
import { MessagesRepository } from '../messages/messages.repository.js';
import { assertProjectConversationAccess } from '../messages/project-conversation-access.helper.js';
import {
  assertTaskConversationAccess,
  normalizeTaskChatActor,
  type TaskChatActor,
} from '../messages/task-conversation-access.helper.js';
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
    // #1714: синхронная проверка видимости задачи для бесед `type === 'task'` до транзакции.
    @Optional() @Inject(TASK_CHAT_READER) private readonly taskChat?: TaskChatReader,
    // #2038: синхронная проверка видимости проекта для проектных бесед до транзакции.
    @Optional() @Inject(PROJECT_CHAT_READER) private readonly projectChat?: ProjectChatReader,
  ) {}

  /** Пометить голосовое сообщение беседы прослушанным текущим пользователем. */
  async markListened(
    actorOrUserId: string | TaskChatActor,
    conversationId: string,
    messageId: string,
  ): Promise<VoiceListenedResult> {
    const actor = normalizeTaskChatActor(actorOrUserId);
    const userId = actor.id;
    const member = await this.conversations.findMembership(conversationId, userId);
    if (!member) {
      throw DomainException.notFound('Conversation not found');
    }
    // Строго ДО транзакции: синхронная проверка видимости задачи (#1714) и проекта (#2038).
    await assertTaskConversationAccess(this.conversations, this.taskChat, conversationId, actor);
    await assertProjectConversationAccess(
      this.conversations,
      this.projectChat,
      conversationId,
      actor,
    );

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
