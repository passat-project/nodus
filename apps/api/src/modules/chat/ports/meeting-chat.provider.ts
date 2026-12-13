import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { CHAT_EVENTS, type ConversationListItem } from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { ErrorCode } from '@nodus/contracts';
import { ConversationMembersRepository } from '../conversations/conversation-members.repository.js';
import { ConversationMembersService } from '../conversations/conversation-members.service.js';
import { ConversationsRepository } from '../conversations/conversations.repository.js';
import { ConversationsService } from '../conversations/conversations.service.js';
import { ConversationsWriteRepository } from '../conversations/conversations-write.repository.js';
import { MessagesService } from '../messages/messages.service.js';
import type { MeetingChatPort, OpenMeetingChatInput } from './meeting-chat.port.js';

/** Максимальная длина заголовка группового чата (`createConversationBodySchema`). */
const CHAT_TITLE_MAX = 128;

/**
 * Реализация порта `MEETING_CHAT_PORT` внутри модуля `chat` (#471):
 * создаёт общий групповой чат серии встреч с первым сообщением-ссылкой
 * и при повторных вызовах досинхронизирует новых участников без создания дублей.
 */
@Injectable()
export class MeetingChatProvider implements MeetingChatPort {
  constructor(
    private readonly conversations: ConversationsService,
    private readonly conversationsRepo: ConversationsRepository,
    private readonly conversationsWrites: ConversationsWriteRepository,
    private readonly membersRepo: ConversationMembersRepository,
    private readonly membersService: ConversationMembersService,
    private readonly messages: MessagesService,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly featureFlags: FeatureFlagService,
  ) {}

  async openOrCreateMeetingGroup(input: OpenMeetingChatInput): Promise<ConversationListItem> {
    if (!(await this.featureFlags.isEnabled('chat'))) {
      throw new DomainException(ErrorCode.NOT_FOUND, 'Модуль чата отключён');
    }
    const uniqueMembers = [...new Set([input.actorId, ...input.memberIds])];

    if (input.existingConversationId) {
      const existingMeta = await this.conversationsRepo.findTypeAndPermissions(
        input.existingConversationId,
      );
      if (existingMeta) {
        const existingId = input.existingConversationId;
        // Гарантируем, что инициатор (участник встречи) состоит в чате, даже если приглашён позже.
        const actorMember = await this.conversationsRepo.findMembership(existingId, input.actorId);
        if (!actorMember) {
          await this.txRunner.run(async (tx) => {
            await this.conversationsWrites.lockConversation(existingId, tx);
            const added = await this.membersRepo.addMembers(existingId, [input.actorId], tx);
            if (added.length > 0) {
              await this.eventBus.emit(
                tx,
                CHAT_EVENTS.MEMBER_ADDED,
                { conversationId: existingId, userIds: added, role: 'member' },
                { actorId: input.actorId, aggregateType: 'conversation', aggregateId: existingId },
              );
            }
          });
        }
        const otherMembers = uniqueMembers.filter((id) => id !== input.actorId);
        if (otherMembers.length > 0) {
          await this.membersService
            .add(input.actorId, existingId, { userIds: otherMembers })
            .catch(() => undefined);
        }
        return this.conversations.patch(input.actorId, existingId, { hidden: false });
      }
    }

    const title = input.title.trim().slice(0, CHAT_TITLE_MAX) || 'Встреча';
    const created = await this.conversations.create(input.actorId, {
      type: 'group',
      title,
      visibility: 'closed',
      memberIds: uniqueMembers.filter((id) => id !== input.actorId),
    });
    await this.messages.send(
      { id: input.actorId, permissions: [] },
      created.id,
      { text: input.introText },
      randomUUID(),
    );
    return this.conversations.patch(input.actorId, created.id, { hidden: false });
  }
}
