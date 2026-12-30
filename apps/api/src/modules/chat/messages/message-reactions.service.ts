import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  CHAT_EVENTS,
  ErrorCode,
  stripRichTextToPlain,
  type MessageReactionToggleBody,
} from '@nodus/contracts';

import { EventBus } from '../../../core/events/event-bus.js';
import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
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
import {
  ConversationsRepository,
  type MemberRow,
} from '../conversations/conversations.repository.js';
import type { MessageRow } from './message-row.js';
import { MessagesRepository } from './messages.repository.js';
import { MessagesReactionsRepository } from './messages-reactions.repository.js';
import { UnreadAnchorsRepository } from './unread-anchors.repository.js';
import { assertProjectConversationAccess } from './project-conversation-access.helper.js';
import {
  assertTaskConversationAccess,
  normalizeTaskChatActor,
  type TaskChatActor,
} from './task-conversation-access.helper.js';

/** Максимум разных реакций одного пользователя на одно сообщение (#1711). */
export const MAX_USER_REACTIONS_PER_MESSAGE = 10;
/** Максимум уникальных эмодзи-реакций на одно сообщение (защита payload ленты, #1711). */
export const MAX_UNIQUE_REACTIONS_PER_MESSAGE = 50;

/**
 * Реакции сообщений: toggle своей реакции. Выделено из MessageActionsService
 * (I5: один файл = одна ответственность).
 */
@Injectable()
export class MessageReactionsService {
  constructor(
    private readonly messages: MessagesRepository,
    private readonly reactionsRepo: MessagesReactionsRepository,
    private readonly conversations: ConversationsRepository,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    @Optional() @Inject(LETTER_CHAT_READER) private readonly letterChat?: LetterChatReader,
    @Optional() @Inject(TASK_CHAT_READER) private readonly taskChat?: TaskChatReader,
    @Optional() @Inject(PROJECT_READER) private readonly projectReader?: ProjectReader,
    @Optional() @Inject(PROJECT_CHAT_READER) private readonly projectChat?: ProjectChatReader,
    // #1845: запись/удаление непросмотренных реакций (в конце списка для совместимости позиционных тестов).
    @Optional() private readonly unreadAnchors?: UnreadAnchorsRepository,
  ) {}

  // ===== Реакции =====

  /** Toggle своей реакции (контракт messageReactionToggleBodySchema). */
  async toggleReaction(
    actorOrUserId: string | TaskChatActor,
    conversationId: string,
    messageId: string,
    body: MessageReactionToggleBody,
  ): Promise<{ message: MessageRow; members: MemberRow[] }> {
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
      // Блокируем строку сообщения `FOR UPDATE` при добавлении, чтобы точно соблюсти лимиты (#1711).
      const message =
        !body.remove && typeof this.messages.findByIdInConversationForUpdate === 'function'
          ? await this.messages.findByIdInConversationForUpdate(conversationId, messageId, tx)
          : await this.messages.findByIdInConversation(conversationId, messageId, tx);
      if (!message || message.deletedAt || message.obliterated) {
        throw DomainException.notFound('Message not found');
      }
      if (message.kind === 'system') {
        throw DomainException.forbidden('System messages cannot have reactions');
      }
      if (!body.remove && typeof this.reactionsRepo.countStatsForMessage === 'function') {
        const stats = await this.reactionsRepo.countStatsForMessage(
          messageId,
          userId,
          body.emoji,
          tx,
        );
        if (!stats.userHasEmoji) {
          if (stats.userCount >= MAX_USER_REACTIONS_PER_MESSAGE) {
            throw new DomainException(
              ErrorCode.VALIDATION_FAILED,
              'Reaction limit per user on this message reached',
              { max: MAX_USER_REACTIONS_PER_MESSAGE },
            );
          }
          if (!stats.emojiExists && stats.uniqueEmojiCount >= MAX_UNIQUE_REACTIONS_PER_MESSAGE) {
            throw new DomainException(
              ErrorCode.VALIDATION_FAILED,
              'Unique reaction limit on this message reached',
              { max: MAX_UNIQUE_REACTIONS_PER_MESSAGE },
            );
          }
        }
      }
      const changed = body.remove
        ? await this.reactionsRepo.removeReaction(messageId, userId, body.emoji, tx)
        : await this.reactionsRepo.addReaction(messageId, userId, body.emoji, tx);
      const members = await this.conversations.listMembers([conversationId], tx);
      if (changed) {
        const isAuthorMember =
          message.authorId !== userId && members.some((m) => m.userId === message.authorId);
        let unreadReactionsCount: number | undefined;
        if (this.unreadAnchors) {
          if (body.remove) {
            // При снятии реакции всегда чистим строку якоря (даже если автор временно исключён),
            // чтобы при повторном возвращении в беседу снятая реакция не воскресала (#1845).
            const count = await this.unreadAnchors.removeUnreadReaction(
              conversationId,
              messageId,
              userId,
              body.emoji,
              message.authorId,
              tx,
            );
            if (isAuthorMember) unreadReactionsCount = count;
          } else if (isAuthorMember) {
            unreadReactionsCount = await this.unreadAnchors.recordUnreadReaction(
              {
                conversationId,
                messageId,
                threadRootId: message.threadRootId ?? null,
                recipientId: message.authorId,
                reactorId: userId,
                emoji: body.emoji,
                messageSeq: BigInt(message.seq),
              },
              tx,
            );
          }
        }
        let messagePreview: string | null = null;
        let conversationTitle: string | null | undefined;
        let conversationType: string | undefined;
        if (!body.remove) {
          const plainText = stripRichTextToPlain(message.text ?? '').trim();
          if (plainText) {
            messagePreview = plainText.slice(0, 120);
          } else if (message.kind === 'poll') {
            messagePreview = 'Опрос';
          } else if (typeof this.messages.attachmentsFor === 'function') {
            const atts = await this.messages.attachmentsFor([messageId], tx);
            const first = atts[0];
            if (first) {
              messagePreview =
                first.kind === 'sticker'
                  ? 'Стикер'
                  : first.kind === 'voice' || first.mime.startsWith('audio/')
                    ? 'Голосовое сообщение'
                    : first.kind === 'image'
                      ? 'Фото'
                      : first.mime.startsWith('video/')
                        ? 'Видео'
                        : 'Файл';
            }
          }
          if (typeof this.conversations.findTypeAndPermissions === 'function') {
            const meta = await this.conversations.findTypeAndPermissions(conversationId, tx);
            if (meta) {
              conversationType = meta.type;
              conversationTitle = meta.title;
            }
          }
        }
        await this.eventBus.emit(
          tx,
          body.remove ? CHAT_EVENTS.REACTION_REMOVED : CHAT_EVENTS.REACTION_ADDED,
          {
            conversationId,
            messageId,
            emoji: body.emoji,
            userId,
            messageAuthorId: message.authorId,
            messageSeq: Number(message.seq),
            threadRootId: message.threadRootId ?? null,
            ...(!body.remove ? { messagePreview } : {}),
            ...(conversationType ? { conversationType } : {}),
            ...(conversationTitle !== undefined ? { conversationTitle } : {}),
            ...(unreadReactionsCount !== undefined ? { unreadReactionsCount } : {}),
          },
          { actorId: userId, aggregateType: 'conversation', aggregateId: conversationId },
        );
      }
      const fresh =
        (await this.messages.findByIdInConversation(conversationId, messageId, tx)) ?? message;
      return {
        message: fresh,
        members,
      };
    });
  }
}
