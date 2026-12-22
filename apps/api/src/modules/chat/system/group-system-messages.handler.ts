import { Inject, Injectable } from '@nestjs/common';
import {
  CHAT_EVENTS,
  CHAT_SYSTEM_AUTHOR_ID,
  stripMentionTokens,
  stripRichTextToPlain,
  type ChatConversationUpdatedPayload,
  type ChatMemberAddedPayload,
  type ChatMemberRemovedPayload,
  type ChatMemberRoleChangedPayload,
  type ChatMessagePinnedPayload,
  type DomainEvent,
} from '@nodus/contracts';

import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { ConversationsRepository } from '../conversations/conversations.repository.js';
import { MessagesRepository } from '../messages/messages.repository.js';
import { resolveInlineUserNames, truncateInline } from './system-field-labels.helper.js';
import { SystemMessageService } from './system-message.service.js';

/**
 * Обработчик системных сообщений для групповых чатов (`group`) и
 * самостоятельных каналов без проекта (`project_channel` с `projectId = null`, #313, #733).
 *
 * Правила:
 * - В `group`: добавление участников пачкой, исключение, назначение/снятие
 *   модератора, переименование, смена/удаление фото, закрепление сообщения.
 * - В `project_channel` без проекта («Новости компании»): только переименование
 *   и смена/удаление фото (без шума входа/выхода, как в каналах Telegram).
 * - В беседах сущностей (`task`, `letter`, `project_chat`, `project_node`,
 *   `project_channel` проекта) и в `direct` ничего не пишет — ими управляют
 *   профильные обработчики, чтобы не дублировать синк ростера.
 */
@Injectable()
export class GroupSystemMessagesHandler {
  static readonly eventTypes = [
    CHAT_EVENTS.MEMBER_ADDED,
    CHAT_EVENTS.MEMBER_REMOVED,
    CHAT_EVENTS.MEMBER_ROLE_CHANGED,
    CHAT_EVENTS.CONVERSATION_UPDATED,
    CHAT_EVENTS.MESSAGE_PINNED,
  ] as const;

  constructor(
    private readonly systemMessages: SystemMessageService,
    private readonly conversations: ConversationsRepository,
    private readonly messages: MessagesRepository,
    @Inject(USER_PROFILE_READER) private readonly userProfiles: UserProfileReader,
  ) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const conversationId =
      typeof event.payload.conversationId === 'string' ? event.payload.conversationId : null;
    if (!conversationId) return;
    const conv = await this.conversations.findTypeAndPermissions(conversationId);
    if (!conv) return;

    const isGroup = conv.type === 'group';
    const isStandaloneChannel = conv.type === 'project_channel' && conv.projectId === null;
    if (!isGroup && !isStandaloneChannel) return;

    switch (event.type) {
      case CHAT_EVENTS.CONVERSATION_UPDATED:
        await this.onConversationUpdated(
          conversationId,
          event as DomainEvent<ChatConversationUpdatedPayload>,
        );
        return;
      case CHAT_EVENTS.MEMBER_ADDED:
        if (isGroup && !conv.systemKey) {
          await this.onMembersAdded(conversationId, event as DomainEvent<ChatMemberAddedPayload>);
        }
        return;
      case CHAT_EVENTS.MEMBER_REMOVED:
        if (isGroup && !conv.systemKey) {
          await this.onMemberRemoved(
            conversationId,
            event as DomainEvent<ChatMemberRemovedPayload>,
          );
        }
        return;
      case CHAT_EVENTS.MEMBER_ROLE_CHANGED:
        if (isGroup) {
          await this.onMemberRoleChanged(
            conversationId,
            event as DomainEvent<ChatMemberRoleChangedPayload>,
          );
        }
        return;
      case CHAT_EVENTS.MESSAGE_PINNED:
        if (isGroup) {
          await this.onMessagePinned(
            conversationId,
            event as DomainEvent<ChatMessagePinnedPayload>,
          );
        }
        return;
    }
  }

  private async onConversationUpdated(
    conversationId: string,
    event: DomainEvent<ChatConversationUpdatedPayload>,
  ): Promise<void> {
    if (!event.actorId) return;
    const { title, avatarChanged, avatarAction } = event.payload;
    if (typeof title === 'string' && title.trim().length > 0) {
      await this.systemMessages.post({
        conversationId,
        eventId: event.id,
        suffix: 'title',
        actorId: event.actorId,
        block: {
          kind: 'system',
          event: 'chat_renamed',
          title: truncateInline(title, 100),
        },
      });
    }
    if (avatarChanged) {
      await this.systemMessages.post({
        conversationId,
        eventId: event.id,
        suffix: 'avatar',
        actorId: event.actorId,
        block: {
          kind: 'system',
          event: 'chat_avatar_changed',
          action: avatarAction === 'removed' ? 'removed' : 'set',
        },
      });
    }
  }

  private async onMembersAdded(
    conversationId: string,
    event: DomainEvent<ChatMemberAddedPayload>,
  ): Promise<void> {
    // Начальный состав при создании новой группы не дублируем системной строкой
    // (иначе асинхронный outbox вклинивается в середину первых сообщений, #733).
    if (!event.actorId || event.payload.initial) return;
    const addedIds = event.payload.userIds.filter((id) => id !== event.actorId);
    if (addedIds.length === 0) return;
    const { userNames, extraCount } = await resolveInlineUserNames(this.userProfiles, addedIds);
    if (userNames.length === 0) return;
    await this.systemMessages.post({
      conversationId,
      eventId: event.id,
      actorId: event.actorId,
      block: {
        kind: 'system',
        event: 'chat_members_added',
        userNames,
        ...(extraCount ? { extraCount } : {}),
      },
    });
  }

  private async onMemberRemoved(
    conversationId: string,
    event: DomainEvent<ChatMemberRemovedPayload>,
  ): Promise<void> {
    const actorId = event.payload.actorId ?? event.actorId;
    if (!actorId) return;
    // Самостоятельный выход (#1687): отдельный блок «Покинул чат» вместо «Исключил из чата».
    if (event.payload.left === true || actorId === event.payload.userId) {
      await this.systemMessages.post({
        conversationId,
        eventId: event.id,
        actorId: event.payload.userId,
        block: {
          kind: 'system',
          event: 'chat_member_left',
        },
      });
      return;
    }
    const { userNames } = await resolveInlineUserNames(this.userProfiles, [event.payload.userId]);
    await this.systemMessages.post({
      conversationId,
      eventId: event.id,
      actorId,
      block: {
        kind: 'system',
        event: 'chat_member_removed',
        userName: userNames[0] ?? 'Сотрудник',
      },
    });
  }

  private async onMemberRoleChanged(
    conversationId: string,
    event: DomainEvent<ChatMemberRoleChangedPayload>,
  ): Promise<void> {
    if (event.payload.silent === true) return;
    const actorId = event.payload.actorId ?? event.actorId;
    if (!actorId) return;
    const { userNames } = await resolveInlineUserNames(this.userProfiles, [event.payload.userId]);
    // Автопередача владения при выходе владельца (#1687): помечаем как системное действие.
    const isOwnerTransfer = event.payload.role === 'owner';
    await this.systemMessages.post({
      conversationId,
      eventId: event.id,
      actorId: isOwnerTransfer ? CHAT_SYSTEM_AUTHOR_ID : actorId,
      block: {
        kind: 'system',
        event: 'chat_member_role_changed',
        ...(isOwnerTransfer ? { systemActor: true } : {}),
        userName: userNames[0] ?? 'Сотрудник',
        role: event.payload.role,
      },
    });
  }

  private async onMessagePinned(
    conversationId: string,
    event: DomainEvent<ChatMessagePinnedPayload>,
  ): Promise<void> {
    const actorId = event.payload.pinnedBy ?? event.actorId;
    if (!actorId) return;
    const target = await this.messages.findByIdInConversation(
      conversationId,
      event.payload.messageId,
    );
    // Удалённое или бесследно уничтоженное сообщение не цитируем в системной строке (#733).
    if (!target || target.deletedAt || target.obliterated) return;
    const rawText = target.text ?? '';
    const cleaned =
      target.textFormat === 'markdown'
        ? stripRichTextToPlain(rawText)
        : stripMentionTokens(rawText);
    const plain = cleaned ? truncateInline(cleaned, 80) : '';
    await this.systemMessages.post({
      conversationId,
      eventId: event.id,
      actorId,
      block: {
        kind: 'system',
        event: 'chat_message_pinned',
        targetMessageId: event.payload.messageId,
        ...(plain ? { excerpt: plain } : {}),
      },
    });
  }
}
