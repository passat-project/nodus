import { Inject, Injectable } from '@nestjs/common';
import { CHAT_EVENTS } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { SystemMessageService } from '../system/system-message.service.js';
import { CompanyChatsRepository } from './company-chats.repository.js';

/**
 * Сервис синхронизации системных чатов компании (#1590):
 * - держит состав `company_general` («Общий чат») и `company_news` («Новости компании»)
 *   равным множеству активных сотрудников;
 * - при появлении нового активного сотрудника добавляет его в оба чата с `last_read_seq = last_seq`
 *   и отправляет в «Общий чат» тихое системное сообщение `company_member_joined` (только серая точка);
 * - при деактивации/удалении сотрудника молча исключает его из обоих чатов с `chat.member_removed`.
 */
@Injectable()
export class CompanyChatsService {
  constructor(
    private readonly repo: CompanyChatsRepository,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly systemMessages: SystemMessageService,
    @Inject(USER_PROFILE_READER) private readonly userProfiles: UserProfileReader,
  ) {}

  /** Обрабатывает появление или активацию сотрудника (`directory.user.created` / `activated`). */
  async handleUserJoined(userId: string, actorId: string | null, eventId: string): Promise<void> {
    await this.txRunner.run<void>(async (tx) => {
      // При создании сотрудника по приглашению он сначала в статусе 'invited' — ждём активации.
      const activeTarget = await this.userProfiles.filterActiveUserIds([userId], tx);
      if (activeTarget.length === 0) return;

      const conversations = await this.repo.findOrCreateAll(tx, userId);
      await this.repo.lockAll(
        tx,
        conversations.map((conv) => conv.id),
      );

      const allActiveIds = await this.userProfiles.listActiveIds(tx);
      const adminOwnerId = (await this.userProfiles.findFirstActiveAdminId?.(tx)) ?? null;
      let generalConversationId = '';
      let joinedGeneral = false;

      for (const conv of conversations) {
        const hasOwner = await this.repo.hasOwner(tx, conv.id);
        const ownerCandidateId = hasOwner ? null : adminOwnerId;
        const targetIds = conv.created ? [...new Set([userId, ...allActiveIds])] : [userId];
        const members = targetIds.map((id) => ({
          userId: id,
          role: (ownerCandidateId !== null && ownerCandidateId === id ? 'owner' : 'member') as
            'owner' | 'member',
        }));

        const added = await this.repo.addMissingMembersAtHead(tx, conv.id, members, true);
        const meta = { actorId, aggregateType: 'conversation', aggregateId: conv.id };
        if (conv.created) {
          await this.eventBus.emit(
            tx,
            CHAT_EVENTS.CONVERSATION_CREATED,
            {
              conversationId: conv.id,
              type: conv.type,
              title: conv.title,
              createdBy: conv.createdBy,
              memberIds: added,
            },
            meta,
          );
        } else if (added.length > 0) {
          await this.eventBus.emit(
            tx,
            CHAT_EVENTS.MEMBER_ADDED,
            { conversationId: conv.id, userIds: added, role: 'member' },
            meta,
          );
        }

        if (conv.systemKey === 'company_general') {
          generalConversationId = conv.id;
          joinedGeneral = added.includes(userId);
        }
      }

      if (!generalConversationId || !joinedGeneral) return;
      // Атомарная вставка приветствия в той же транзакции под уже взятым lockAll:
      // при сбое до коммита откатятся оба действия и повторная доставка outbox не потеряет лог.
      await this.postWelcomeMessage(tx, generalConversationId, userId, eventId);
    });
  }

  /** Молча удаляет выбывшего или отменённого сотрудника из системных корпоративных чатов. */
  async handleUserLeft(userId: string, actorId: string | null): Promise<void> {
    await this.txRunner.run(async (tx) => {
      const conversations = await this.repo.findExisting(tx);
      if (conversations.length === 0) return;

      await this.repo.lockAll(
        tx,
        conversations.map((conv) => conv.id),
      );
      for (const conv of conversations) {
        const removed = await this.repo.removeMember(tx, conv.id, userId);
        if (!removed) continue;
        await this.eventBus.emit(
          tx,
          CHAT_EVENTS.MEMBER_REMOVED,
          { conversationId: conv.id, userId, actorId },
          { actorId, aggregateType: 'conversation', aggregateId: conv.id },
        );
      }
    });
  }

  private async postWelcomeMessage(
    tx: TransactionClient,
    conversationId: string,
    userId: string,
    eventId: string,
  ): Promise<void> {
    const [profile] = await this.userProfiles.findExportProfiles([userId], tx);
    if (!profile) return;
    await this.systemMessages.postInTx(tx, {
      conversationId,
      eventId,
      suffix: 'company_member_joined',
      actorId: null,
      block: {
        kind: 'system',
        event: 'company_member_joined',
        userName: profile.displayName,
        positionName: profile.positionName,
        departmentName: profile.departmentName,
      },
    });
  }
}
