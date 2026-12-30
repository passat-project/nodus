import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  CHAT_EVENTS,
  type ConversationMemberRole,
  type MessagePin,
  type UserRef,
} from '@nodus/contracts';

import { EventBus } from '../../../core/events/event-bus.js';
import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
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
import { resolveConversationReadAccess } from '../conversations/conversation-read-access.helper.js';
import {
  ConversationsRepository,
  type MemberRow,
} from '../conversations/conversations.repository.js';
import { can, parsePermissions } from '../permissions.js';
import { MessageDtoMapper } from './message-dto.mapper.js';
import { MessagePinsRepository, type PinRecord } from './message-pins.repository.js';
import type { MessageRow } from './message-row.js';
import { MessagesRepository } from './messages.repository.js';
import { assertProjectConversationAccess } from './project-conversation-access.helper.js';
import {
  assertTaskConversationAccess,
  normalizeTaskChatActor,
  type TaskChatActor,
} from './task-conversation-access.helper.js';

/**
 * Закрепы сообщений: лента закрепов, pin (идемпотентный) / unpin. Выделено
 * из MessageActionsService (I5: один файл = одна ответственность).
 */
@Injectable()
export class MessagePinsService {
  constructor(
    private readonly messages: MessagesRepository,
    private readonly pins: MessagePinsRepository,
    private readonly conversations: ConversationsRepository,
    private readonly mapper: MessageDtoMapper,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    @Inject(USER_PROFILE_READER) private readonly userProfiles: UserProfileReader,
    @Optional() @Inject(LETTER_CHAT_READER) private readonly letterChat?: LetterChatReader,
    @Optional() @Inject(TASK_CHAT_READER) private readonly taskChat?: TaskChatReader,
    @Optional() @Inject(PROJECT_READER) private readonly projectReader?: ProjectReader,
    @Optional() @Inject(PROJECT_CHAT_READER) private readonly projectChat?: ProjectChatReader,
  ) {}

  /** Проверяет право управлять закрепами: в каналах и ограниченных беседах требует право `post` (#1711). */
  private async assertCanManagePins(
    actor: { id: string; permissions: readonly string[] },
    role: string,
    conversationId: string,
    tx: import('../../../core/database/transaction-runner.js').TransactionClient,
  ): Promise<void> {
    if (typeof this.conversations.findTypeAndPermissions !== 'function') return;
    const conv = await this.conversations.findTypeAndPermissions(conversationId, tx);
    if (!conv) throw DomainException.notFound('Conversation not found');
    if (conv.type === 'project_channel' && conv.projectId) {
      const allowed = this.projectChat
        ? await this.projectChat.canPost(conv.projectId, actor, tx)
        : false;
      if (!allowed) {
        throw DomainException.forbidden('No permission to manage pins in this channel');
      }
      return;
    }
    const validRole: ConversationMemberRole | null =
      role === 'owner' || role === 'admin' || role === 'member' ? role : null;
    if (!validRole || !can(validRole, parsePermissions(conv.permissions), 'post')) {
      throw DomainException.forbidden('No permission to manage pins in this conversation');
    }
  }

  private privacyPorts() {
    return {
      letterChat: this.letterChat,
      taskChat: this.taskChat,
      projectReader: this.projectReader,
    };
  }

  // ===== Закрепы =====

  /** Лента закрепов (снапшоты целых сообщений, свежие первыми):
   *  доступна участникам, решающим задачи (#433) и читателям «Ленты» проекта (#456, #1916). */
  async listPins(
    actorOrUserId: string | TaskChatActor,
    conversationId: string,
  ): Promise<MessagePin[]> {
    const actor = normalizeTaskChatActor(actorOrUserId);
    const userId = actor.id;
    await resolveConversationReadAccess(
      {
        conversations: this.conversations,
        projectChat: this.projectChat,
        taskChat: this.taskChat,
        letterChat: this.letterChat,
      },
      actor,
      conversationId,
    );
    await assertConversationVisibleForAi(this.conversations, conversationId, this.privacyPorts());
    const records = await this.pins.listWithMessages(conversationId);
    const members = await this.conversations.listMembers([conversationId]);
    const dtos = await this.mapper.toDtos(
      records.map((r) => r.message),
      { viewerId: userId, members },
    );
    const byId = new Map(dtos.map((dto) => [dto.id, dto]));
    const pinnerIds = [...new Set(records.map((r) => r.pin.pinnedBy))];
    const pinnerRefs = new Map(
      (await this.userProfiles.findRefs(pinnerIds)).map((ref) => [ref.id, ref]),
    );
    return records.flatMap(({ pin }) => {
      const message = byId.get(pin.messageId);
      const pinnedBy = pinnerRefs.get(pin.pinnedBy);
      return message && pinnedBy
        ? [{ message, pinnedBy, pinnedAt: pin.pinnedAt.toISOString() }]
        : [];
    });
  }

  /** Закрепить живое сообщение (в каналах и ограниченных чатах — по праву `post`, #1711); идемпотентно. */
  async pin(
    actorOrUserId: string | TaskChatActor,
    conversationId: string,
    messageId: string,
  ): Promise<{
    pin: PinRecord;
    message: MessageRow;
    members: MemberRow[];
    pinnedByRef: UserRef;
  }> {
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
      const membership = await this.conversations.findMembership(conversationId, userId, tx);
      if (!membership) {
        throw DomainException.notFound('Conversation not found');
      }
      await this.assertCanManagePins(actor, membership.role, conversationId, tx);
      await assertConversationVisibleForAi(
        this.conversations,
        conversationId,
        this.privacyPorts(),
        tx,
      );
      // Блокируем строку сообщения `FOR UPDATE`, исключая гонку закрепления с удалением (#1711).
      const message =
        typeof this.messages.findByIdInConversationForUpdate === 'function'
          ? await this.messages.findByIdInConversationForUpdate(conversationId, messageId, tx)
          : await this.messages.findByIdInConversation(conversationId, messageId, tx);
      if (!message || message.deletedAt || message.obliterated) {
        throw DomainException.notFound('Message not found');
      }
      if (message.kind === 'system') {
        throw DomainException.forbidden('System messages cannot be pinned');
      }
      const created = await this.pins.pin(conversationId, messageId, userId, tx);
      const pin = created
        ? { conversationId, messageId, pinnedBy: userId, pinnedAt: new Date() }
        : // tx — чтение по соединению транзакции (правило пула, раунд 3).
          ((await this.pins.findByMessage(messageId, tx)) ?? {
            conversationId,
            messageId,
            pinnedBy: userId,
            pinnedAt: new Date(),
          });
      if (created) {
        await this.eventBus.emit(
          tx,
          CHAT_EVENTS.MESSAGE_PINNED,
          { conversationId, messageId, pinnedBy: userId },
          { actorId: userId, aggregateType: 'conversation', aggregateId: conversationId },
        );
      }
      const [pinnedByRef] = await this.userProfiles.findRefs([pin.pinnedBy], tx);
      return {
        pin,
        message,
        members: await this.conversations.listMembers([conversationId], tx),
        pinnedByRef: pinnedByRef ?? {
          id: pin.pinnedBy,
          displayName: 'Пользователь',
          avatarUrl: null,
        },
      };
    });
  }

  /** Открепить (в каналах и ограниченных чатах — по праву `post`, #1711); откреп незакреплённого — 404. */
  async unpin(
    actorOrUserId: string | TaskChatActor,
    conversationId: string,
    messageId: string,
  ): Promise<void> {
    const actor = normalizeTaskChatActor(actorOrUserId);
    const userId = actor.id;
    await assertTaskConversationAccess(this.conversations, this.taskChat, conversationId, actor);
    await assertProjectConversationAccess(
      this.conversations,
      this.projectChat,
      conversationId,
      actor,
    );
    await this.txRunner.run(async (tx) => {
      const membership = await this.conversations.findMembership(conversationId, userId, tx);
      if (!membership) {
        throw DomainException.notFound('Conversation not found');
      }
      await this.assertCanManagePins(actor, membership.role, conversationId, tx);
      await assertConversationVisibleForAi(
        this.conversations,
        conversationId,
        this.privacyPorts(),
        tx,
      );
      if (!(await this.pins.unpin(conversationId, messageId, tx))) {
        throw DomainException.notFound('Message not found');
      }
      await this.eventBus.emit(
        tx,
        CHAT_EVENTS.MESSAGE_UNPINNED,
        { conversationId, messageId, unpinnedBy: userId },
        { actorId: userId, aggregateType: 'conversation', aggregateId: conversationId },
      );
    });
  }
}
