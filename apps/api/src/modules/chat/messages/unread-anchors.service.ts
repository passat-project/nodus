import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  CHAT_EVENTS,
  type ConversationUnreadAnchors,
  type ReadMentionsBody,
  type ReadMentionsResult,
  type ReadReactionsBody,
  type ReadReactionsResult,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  LETTER_CHAT_READER,
  type LetterChatReader,
} from '../../correspondence/ports/letter-chat-reader.port.js';
import {
  PROJECT_CHAT_READER,
  PROJECT_READER,
  type ProjectChatReader,
  type ProjectReader,
} from '../../projects/ports/project-reader.port.js';
import { TASK_CHAT_READER, type TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import { assertConversationVisibleForAi } from '../conversations/conversation-ai-privacy.js';
import { ConversationsRepository } from '../conversations/conversations.repository.js';
import { assertProjectConversationAccess } from './project-conversation-access.helper.js';
import {
  assertTaskConversationAccess,
  normalizeTaskChatActor,
  type TaskChatActor,
} from './task-conversation-access.helper.js';
import { UnreadAnchorsRepository } from './unread-anchors.repository.js';

/**
 * Сервис якорей непрочитанных упоминаний и непросмотренных реакций (#1845):
 * проверяет доступ к беседе/задаче/проекту, возвращает очередь якорей для кнопок
 * `@` и `♥`, гасит реакции при просмотре или ПКМ-сбросе и эмитит личные события
 * синхронизации устройств (`chat.reactions_read`, `chat.mentions_read`).
 */
@Injectable()
export class UnreadAnchorsService {
  constructor(
    private readonly anchors: UnreadAnchorsRepository,
    private readonly conversations: ConversationsRepository,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    @Optional() @Inject(LETTER_CHAT_READER) private readonly letterChat?: LetterChatReader,
    @Optional() @Inject(TASK_CHAT_READER) private readonly taskChat?: TaskChatReader,
    @Optional() @Inject(PROJECT_READER) private readonly projectReader?: ProjectReader,
    @Optional() @Inject(PROJECT_CHAT_READER) private readonly projectChat?: ProjectChatReader,
  ) {}

  /** Возвращает очередь непрочитанных упоминаний и непросмотренных реакций беседы. */
  async listAnchors(
    actorOrUserId: string | TaskChatActor,
    conversationId: string,
  ): Promise<ConversationUnreadAnchors> {
    const actor = normalizeTaskChatActor(actorOrUserId);
    const userId = actor.id;
    await assertTaskConversationAccess(this.conversations, this.taskChat, conversationId, actor);
    await assertProjectConversationAccess(
      this.conversations,
      this.projectChat,
      conversationId,
      actor,
    );
    if (!(await this.conversations.findMembership(conversationId, userId))) {
      throw DomainException.notFound('Conversation not found');
    }
    await assertConversationVisibleForAi(this.conversations, conversationId, {
      letterChat: this.letterChat,
      taskChat: this.taskChat,
      projectReader: this.projectReader,
    });
    return this.anchors.listAnchors(conversationId, userId);
  }

  /** Отмечает просмотренными реакции на указанных сообщениях или во всей беседе/треде. */
  async markReactionsRead(
    actorOrUserId: string | TaskChatActor,
    conversationId: string,
    body: ReadReactionsBody,
  ): Promise<ReadReactionsResult> {
    const actor = normalizeTaskChatActor(actorOrUserId);
    const userId = actor.id;
    await assertTaskConversationAccess(this.conversations, this.taskChat, conversationId, actor);
    await assertProjectConversationAccess(
      this.conversations,
      this.projectChat,
      conversationId,
      actor,
    );
    return this.txRunner.run(async (tx) => {
      if (!(await this.conversations.findMembership(conversationId, userId, tx))) {
        throw DomainException.notFound('Conversation not found');
      }
      await assertConversationVisibleForAi(
        this.conversations,
        conversationId,
        {
          letterChat: this.letterChat,
          taskChat: this.taskChat,
          projectReader: this.projectReader,
        },
        tx,
      );
      const result = await this.anchors.markReactionsRead(
        conversationId,
        userId,
        {
          messageIds: body.messageIds,
          all: body.all,
          threadRootId: body.threadRootId ?? null,
        },
        tx,
      );
      if (result.clearedCount > 0 || body.all) {
        await this.eventBus.emit(
          tx,
          CHAT_EVENTS.REACTIONS_READ,
          {
            conversationId,
            userId,
            ...(body.messageIds ? { messageIds: body.messageIds } : {}),
            ...(body.all ? { all: true } : {}),
            ...(body.threadRootId ? { threadRootId: body.threadRootId } : {}),
            unreadReactionsCount: result.unreadReactionsCount,
          },
          { actorId: userId, aggregateType: 'conversation', aggregateId: conversationId },
        );
      }
      return result;
    });
  }

  /** Сбрасывает непрочитанные упоминания в беседе (ПКМ по кнопке `@`, #1845). */
  async markMentionsRead(
    actorOrUserId: string | TaskChatActor,
    conversationId: string,
    body: ReadMentionsBody,
  ): Promise<ReadMentionsResult> {
    const actor = normalizeTaskChatActor(actorOrUserId);
    const userId = actor.id;
    await assertTaskConversationAccess(this.conversations, this.taskChat, conversationId, actor);
    await assertProjectConversationAccess(
      this.conversations,
      this.projectChat,
      conversationId,
      actor,
    );
    return this.txRunner.run(async (tx) => {
      if (!(await this.conversations.findMembership(conversationId, userId, tx))) {
        throw DomainException.notFound('Conversation not found');
      }
      await assertConversationVisibleForAi(
        this.conversations,
        conversationId,
        {
          letterChat: this.letterChat,
          taskChat: this.taskChat,
          projectReader: this.projectReader,
        },
        tx,
      );
      const unreadMentionsCount = await this.anchors.markMentionsRead(
        conversationId,
        userId,
        tx,
        body.threadRootId ?? null,
      );
      await this.eventBus.emit(
        tx,
        CHAT_EVENTS.MENTIONS_READ,
        {
          conversationId,
          userId,
          ...(body.threadRootId ? { threadRootId: body.threadRootId } : {}),
          unreadMentionsCount,
        },
        { actorId: userId, aggregateType: 'conversation', aggregateId: conversationId },
      );
      return { unreadMentionsCount };
    });
  }
}
