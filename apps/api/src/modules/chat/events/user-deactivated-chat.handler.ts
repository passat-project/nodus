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
 * `directory.user.deleted`, #1686, #1711):
 * - При увольнении (`USER_DEACTIVATED`): НЕ удаляет строку из `conversation_members`,
 *   чтобы при повторном приёме сотрудник автоматически вернулся в прежние чаты
 *   (как в Битрикс24), и НЕ пишет ложное системное сообщение «исключил/покинул».
 *   Отображение уволенного скрывается в списках/счётчиках и доступно только
 *   владельцу/модератору/системному админу. В ручных группах и непроектных
 *   каналах роль `owner` передаётся первому активному участнику, а уволенный
 *   понижается до `member`, чтобы в беседе не осталось двух владельцев.
 * - При физическом удалении (`USER_DELETED` — отмена неактивированного приглашения):
 *   удаляет строку из не-личных бесед с передачей `owner`.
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

    const isDeletion = event.type === DIRECTORY_EVENTS.USER_DELETED;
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
            1000,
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
                if (!isDeletion) {
                  // Понижаем уволенного владельца до `member` и пишем тихое событие (I9, #1686).
                  const demoted = await this.memberships.updateMemberRole(
                    conversationId,
                    userId,
                    'member',
                    tx,
                  );
                  if (demoted) {
                    await this.eventBus.emit(
                      tx,
                      CHAT_EVENTS.MEMBER_ROLE_CHANGED,
                      { conversationId, userId, role: 'member', actorId, silent: true },
                      { actorId, aggregateType: 'conversation', aggregateId: conversationId },
                    );
                  }
                }
              }
            }
          }
        }

        // При увольнении сохраняем членство для автовозврата и не пишем системное сообщение (#1686).
        if (!isDeletion) return;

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
