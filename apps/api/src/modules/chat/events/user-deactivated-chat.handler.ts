import { Inject, Injectable } from '@nestjs/common';
import {
  CHAT_EVENTS,
  DIRECTORY_EVENTS,
  type DomainEvent,
  type DomainEventHandler,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { ConversationMembersRepository } from '../conversations/conversation-members.repository.js';
import { ConversationsRepository } from '../conversations/conversations.repository.js';
import { ConversationsWriteRepository } from '../conversations/conversations-write.repository.js';

interface UserLifecyclePayload {
  userId?: string;
}

/**
 * Обработчик деактивации/удаления сотрудника (`directory.user.deactivated` /
 * `directory.user.deleted`, #1711): исключает уволенного пользователя из всех
 * не-личных бесед (групп, ручных каналов, проектных/задачных/писемных чатов),
 * передаёт роль `owner` следующему активному участнику в ручных группах/каналах
 * и чистит черновики/подписки тредов. Личные (`direct`) не удаляются, чтобы не
 * ломать отображение истории у собеседников; системные `company_*` ведёт
 * `CompanyUserDeactivatedChatHandler`.
 */
@Injectable()
export class UserDeactivatedChatHandler implements DomainEventHandler<UserLifecyclePayload> {
  static readonly eventTypes = [
    DIRECTORY_EVENTS.USER_DEACTIVATED,
    DIRECTORY_EVENTS.USER_DELETED,
  ] as const;

  constructor(
    private readonly conversations: ConversationsRepository,
    private readonly writes: ConversationsWriteRepository,
    private readonly memberships: ConversationMembersRepository,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    @Inject(USER_PROFILE_READER) private readonly userProfiles: UserProfileReader,
  ) {}

  async handle(event: DomainEvent<UserLifecyclePayload>): Promise<void> {
    const userId = event.payload?.userId;
    if (typeof userId !== 'string' || userId.length === 0) return;

    const conversationIds = await this.memberships.listNonDirectConversationIdsForUser(userId);
    const actorId = event.actorId ?? userId;
    for (const conversationId of conversationIds) {
      await this.txRunner.run(async (tx) => {
        await this.writes.lockConversation(conversationId, tx);
        const member = await this.conversations.findMembership(conversationId, userId, tx);
        if (!member) return;

        const conv = await this.conversations.findTypeAndPermissions(conversationId, tx);
        if (!conv || conv.type === 'direct' || conv.systemKey !== null) return;

        // В ручных группах и каналах без проекта передаём роль `owner` активному кандидату.
        const isManualGroupOrChannel =
          conv.type === 'group' || (conv.type === 'project_channel' && conv.projectId === null);
        if (member.role === 'owner' && isManualGroupOrChannel) {
          const candidates = await this.memberships.listNextOwnerCandidates(
            conversationId,
            userId,
            tx,
          );
          if (candidates.length > 0) {
            const activeSet = new Set(await this.userProfiles.filterActiveUserIds(candidates, tx));
            const nextOwnerId = candidates.find((id) => activeSet.has(id));
            if (nextOwnerId) {
              const promoted = await this.memberships.updateMemberRole(
                conversationId,
                nextOwnerId,
                'owner',
                tx,
              );
              if (promoted) {
                await this.eventBus.emit(
                  tx,
                  CHAT_EVENTS.MEMBER_ROLE_CHANGED,
                  { conversationId, userId: nextOwnerId, role: 'owner', actorId },
                  { actorId, aggregateType: 'conversation', aggregateId: conversationId },
                );
              }
            }
          }
        }

        const removed = await this.memberships.removeMember(conversationId, userId, tx);
        if (!removed) return;

        await this.eventBus.emit(
          tx,
          CHAT_EVENTS.MEMBER_REMOVED,
          { conversationId, userId, actorId },
          { actorId, aggregateType: 'conversation', aggregateId: conversationId },
        );
      });
    }
  }
}
