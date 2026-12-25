import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { CHAT_EVENTS, ErrorCode, type ConversationListItem } from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { ConversationMembersRepository } from '../conversations/conversation-members.repository.js';
import { ConversationMembersService } from '../conversations/conversation-members.service.js';
import { ConversationsRepository } from '../conversations/conversations.repository.js';
import { ConversationsService } from '../conversations/conversations.service.js';
import { ConversationsWriteRepository } from '../conversations/conversations-write.repository.js';
import { MessagesService } from '../messages/messages.service.js';
import type { MeetingChatPort, OpenMeetingChatInput } from './meeting-chat.port.js';

/** Максимальная длина заголовка группового чата (`createConversationBodySchema`). */
const CHAT_TITLE_MAX = 128;
/** Предел числа участников группы при авто-добавлении (синхронно с `ConversationMembersService`). */
const MAX_GROUP_MEMBERS = 200;

/**
 * Реализация порта `MEETING_CHAT_PORT` внутри модуля `chat` (#471):
 * - атомарно привязывает новый чат к серии через `claimSeriesConversation` ДО отправки `introText`
 *   (исключает TOCTOU-дубли, чаты-сироты и утечку приватного названия в Web Push);
 * - при повторных вызовах досинхронизирует участников без превышения `MAX_GROUP_MEMBERS`.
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
      const opened = await this.openExistingGroup(
        input.existingConversationId,
        input,
        uniqueMembers,
      );
      if (opened) return opened;
    }

    // Fail-closed защита: актёр без права авто-вступления в серию не может создать и привязать новый чат серии.
    if (input.allowAutoJoinActor === false) {
      throw new DomainException(ErrorCode.FORBIDDEN, 'Нет доступа к чату встречи');
    }

    const title = input.title.trim().slice(0, CHAT_TITLE_MAX) || 'Встреча';
    // Создаём группу пока только с инициатором, чтобы при проигрыше гонки удалить её бесследно.
    const created = await this.conversations.create(input.actorId, {
      type: 'group',
      title,
      visibility: 'closed',
      memberIds: [],
    });

    if (input.claimSeriesConversation) {
      let claim: { conversationId: string; claimed: boolean };
      try {
        claim = await input.claimSeriesConversation(created.id);
      } catch (err) {
        await this.conversationsWrites.deleteEmptyGroup(created.id).catch(() => undefined);
        throw err;
      }
      if (!claim.claimed && claim.conversationId !== created.id) {
        await this.conversationsWrites.deleteEmptyGroup(created.id).catch(() => undefined);
        const winner = await this.openExistingGroup(claim.conversationId, input, uniqueMembers);
        if (winner) return winner;
      }
    }

    const otherMembers = uniqueMembers.filter((id) => id !== input.actorId);
    if (otherMembers.length > 0) {
      await this.membersService
        .add(input.actorId, created.id, { userIds: otherMembers })
        .catch(() => undefined);
    }
    await this.messages.send(
      { id: input.actorId, permissions: [] },
      created.id,
      { text: input.introText },
      randomUUID(),
    );
    return this.conversations.patch(input.actorId, created.id, { hidden: false });
  }

  /** Открывает существующий чат серии с безопасной проверкой членства и лимита участников. */
  private async openExistingGroup(
    existingId: string,
    input: OpenMeetingChatInput,
    uniqueMembers: readonly string[],
  ): Promise<ConversationListItem | null> {
    const existingMeta = await this.conversationsRepo.findTypeAndPermissions(existingId);
    if (!existingMeta) return null;

    const actorMember = await this.conversationsRepo.findMembership(existingId, input.actorId);
    if (!actorMember && input.allowAutoJoinActor === false) {
      throw new DomainException(ErrorCode.FORBIDDEN, 'Нет доступа к чату встречи');
    }
    if (!actorMember) {
      await this.txRunner.run(async (tx) => {
        await this.conversationsWrites.lockConversation(existingId, tx);
        const currentMembers = await this.conversationsRepo.listMembers([existingId], tx);
        if (currentMembers.length >= MAX_GROUP_MEMBERS) return;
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
