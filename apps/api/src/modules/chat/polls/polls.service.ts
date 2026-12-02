import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  CHAT_EVENTS,
  ErrorCode,
  type PollEditBody,
  type PollOptionAddBody,
  type PollVoteBody,
  type PollVotersResult,
} from '@nodus/contracts';

import { EventBus } from '../../../core/events/event-bus.js';
import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import {
  ConversationsRepository,
  type MemberRow,
} from '../conversations/conversations.repository.js';
import { fallbackRef } from '../messages/message-reply-preview.js';
import type { MessageRow } from '../messages/message-row.js';
import { MessagesRepository } from '../messages/messages.repository.js';
import { buildPollBlock, buildPollDraft } from './poll-draft.js';
import { buildPollView } from './poll-dto.js';
import { PollExportService } from './poll-export.service.js';
import { PollsRepository } from './polls.repository.js';
import type { PollDraft, PollRow } from './poll.types.js';

export interface PollMutationResult {
  message: MessageRow;
  members: MemberRow[];
}

/**
 * Опросы в чатах (#1121): голосование, закрытие, правка до первого голоса,
 * список голосующих и выгрузка. Создание опроса — общий путь отправки
 * сообщения (`MessagesService.send` + `poll` в теле), чтобы сохранить seq,
 * идемпотентность, outbox и уведомления.
 */
@Injectable()
export class PollsService {
  constructor(
    private readonly polls: PollsRepository,
    private readonly messages: MessagesRepository,
    private readonly conversations: ConversationsRepository,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly exporter: PollExportService,
    @Inject(USER_PROFILE_READER) private readonly userProfiles: UserProfileReader,
  ) {}

  /** Голос/переголосование: итоговый набор вариантов. */
  async vote(
    userId: string,
    conversationId: string,
    messageId: string,
    body: PollVoteBody,
  ): Promise<PollMutationResult> {
    return this.txRunner.run(async (tx) => {
      const membership = await this.conversations.findMembership(conversationId, userId, tx);
      if (!membership) throw DomainException.notFound('Conversation not found');
      const message = await this.messages.findByIdInConversation(conversationId, messageId, tx);
      if (!message || message.deletedAt) throw DomainException.notFound('Message not found');
      const poll = await this.polls.lockForMessage(messageId, tx);
      if (!poll) throw DomainException.notFound('Poll not found');
      assertOpen(poll);

      const optionIds = [...new Set(body.optionIds)];
      const allowed = await this.polls.optionIds(poll.id, tx);
      if (optionIds.length !== body.optionIds.length || optionIds.some((id) => !allowed.has(id))) {
        throw new DomainException(
          ErrorCode.CHAT_POLL_OPTION_INVALID,
          'Poll option does not belong to this poll',
        );
      }
      if (!poll.multiple && optionIds.length !== 1) {
        throw new DomainException(
          ErrorCode.CHAT_POLL_OPTION_INVALID,
          'Single-choice poll accepts exactly one option',
        );
      }
      const existing = await this.polls.votesOfUser(poll.id, userId, tx);
      if (existing.length > 0 && !poll.revote) {
        throw new DomainException(
          ErrorCode.CHAT_POLL_REVOTE_DISABLED,
          'Revoting is disabled for this poll',
        );
      }

      await this.polls.replaceVotes(poll.id, userId, optionIds, tx);
      await this.eventBus.emit(
        tx,
        CHAT_EVENTS.POLL_VOTE,
        { conversationId, messageId, pollId: poll.id },
        { actorId: userId, aggregateType: 'conversation', aggregateId: conversationId },
      );
      return this.fresh(messageId, conversationId, tx);
    });
  }

  /** Отмена своего голоса: удалить все выборы зрителя (переголосование
   *  разрешено настройкой). Повтор без голоса — идемпотентный no-op. */
  async withdrawVote(
    userId: string,
    conversationId: string,
    messageId: string,
  ): Promise<PollMutationResult> {
    return this.txRunner.run(async (tx) => {
      if (!(await this.conversations.findMembership(conversationId, userId, tx))) {
        throw DomainException.notFound('Conversation not found');
      }
      const message = await this.messages.findByIdInConversation(conversationId, messageId, tx);
      if (!message || message.deletedAt) throw DomainException.notFound('Message not found');
      const poll = await this.polls.lockForMessage(messageId, tx);
      if (!poll) throw DomainException.notFound('Poll not found');
      assertOpen(poll);
      const existing = await this.polls.votesOfUser(poll.id, userId, tx);
      if (existing.length === 0) return this.fresh(messageId, conversationId, tx);
      if (!poll.revote) {
        throw new DomainException(
          ErrorCode.CHAT_POLL_REVOTE_DISABLED,
          'Revoting is disabled for this poll',
        );
      }
      await this.polls.replaceVotes(poll.id, userId, [], tx);
      await this.eventBus.emit(
        tx,
        CHAT_EVENTS.POLL_VOTE,
        { conversationId, messageId, pollId: poll.id },
        { actorId: userId, aggregateType: 'conversation', aggregateId: conversationId },
      );
      return this.fresh(messageId, conversationId, tx);
    });
  }

  /** Свой вариант ответа — любой участник, пока опрос открыт; сразу всем. */
  async addOption(
    userId: string,
    conversationId: string,
    messageId: string,
    body: PollOptionAddBody,
  ): Promise<PollMutationResult> {
    return this.txRunner.run(async (tx) => {
      if (!(await this.conversations.findMembership(conversationId, userId, tx))) {
        throw DomainException.notFound('Conversation not found');
      }
      const message = await this.messages.findByIdInConversation(conversationId, messageId, tx);
      if (!message || message.deletedAt) throw DomainException.notFound('Message not found');
      const poll = await this.polls.lockForMessage(messageId, tx);
      if (!poll) throw DomainException.notFound('Poll not found');
      assertOpen(poll);
      const snapshot = await this.polls.snapshotForMessage(messageId, tx);
      if (!snapshot) throw DomainException.notFound('Poll not found');
      if (snapshot.options.length >= 12) {
        throw new DomainException(ErrorCode.CHAT_POLL_OPTIONS_LIMIT, 'Poll already has 12 options');
      }
      const text = body.text.trim();
      const normalized = text.toLocaleLowerCase('ru-RU');
      if (
        snapshot.options.some((option) => option.text.toLocaleLowerCase('ru-RU') === normalized)
      ) {
        throw new DomainException(
          ErrorCode.CHAT_POLL_OPTION_DUPLICATE,
          'Poll option already exists',
        );
      }
      const option = {
        id: randomUUID(),
        pollId: poll.id,
        text,
        sortOrder: snapshot.options.length,
      };
      await this.polls.appendOption(tx, option);
      const draft: PollDraft = {
        pollId: poll.id,
        question: poll.question,
        options: [
          ...snapshot.options.map((row) => ({ id: row.id, text: row.text })),
          { id: option.id, text: option.text },
        ],
        multiple: poll.multiple,
        anonymous: poll.anonymous,
        revote: poll.revote,
        closesAt: poll.closesAt,
      };
      await this.polls.updatePayload(tx, messageId, buildPollBlock(draft));
      await this.eventBus.emit(
        tx,
        CHAT_EVENTS.POLL_EDITED,
        { conversationId, messageId, pollId: poll.id },
        { actorId: userId, aggregateType: 'conversation', aggregateId: conversationId },
      );
      return this.fresh(messageId, conversationId, tx);
    });
  }

  /** Досрочное закрытие: автор или админ/владелец беседы (в личной — автор). */
  async close(
    userId: string,
    conversationId: string,
    messageId: string,
  ): Promise<PollMutationResult> {
    return this.txRunner.run(async (tx) => {
      const membership = await this.conversations.findMembership(conversationId, userId, tx);
      if (!membership) throw DomainException.notFound('Conversation not found');
      const message = await this.messages.findByIdInConversation(conversationId, messageId, tx);
      if (!message || message.deletedAt) throw DomainException.notFound('Message not found');
      const poll = await this.polls.lockForMessage(messageId, tx);
      if (!poll) throw DomainException.notFound('Poll not found');
      if (poll.closedAt !== null || (poll.closesAt !== null && poll.closesAt <= new Date())) {
        // Идемпотентность: повторное закрытие возвращает текущее состояние.
        return this.fresh(messageId, conversationId, tx);
      }
      if (!canModerate(poll, userId, membership.role)) {
        throw DomainException.forbidden('Only the author or a chat admin can close the poll');
      }
      await this.polls.close(poll.id, tx);
      await this.eventBus.emit(
        tx,
        CHAT_EVENTS.POLL_CLOSED,
        { conversationId, messageId, pollId: poll.id },
        { actorId: userId, aggregateType: 'conversation', aggregateId: conversationId },
      );
      return this.fresh(messageId, conversationId, tx);
    });
  }

  /** Правка вопроса/вариантов/настроек — автор и только до первого голоса. */
  async edit(
    userId: string,
    conversationId: string,
    messageId: string,
    body: PollEditBody,
  ): Promise<PollMutationResult> {
    return this.txRunner.run(async (tx) => {
      if (!(await this.conversations.findMembership(conversationId, userId, tx))) {
        throw DomainException.notFound('Conversation not found');
      }
      const message = await this.messages.findByIdInConversation(conversationId, messageId, tx);
      if (!message || message.deletedAt) throw DomainException.notFound('Message not found');
      const poll = await this.polls.lockForMessage(messageId, tx);
      if (!poll) throw DomainException.notFound('Poll not found');
      assertOpen(poll);
      if (poll.authorId !== userId) {
        throw DomainException.forbidden('Only the poll author can edit it');
      }
      if ((await this.polls.countVotes(poll.id, tx)) > 0) {
        throw new DomainException(
          ErrorCode.CHAT_POLL_EDIT_LOCKED,
          'Poll cannot be edited after the first vote',
        );
      }
      const draft = buildPollDraft(body, poll.conversationType, poll.id);
      await this.polls.edit(tx, poll.id, draft);
      await this.polls.updateMessageSnapshot(tx, messageId, draft.question, buildPollBlock(draft));
      await this.eventBus.emit(
        tx,
        CHAT_EVENTS.POLL_EDITED,
        { conversationId, messageId, pollId: poll.id },
        { actorId: userId, aggregateType: 'conversation', aggregateId: conversationId },
      );
      return this.fresh(messageId, conversationId, tx);
    });
  }

  /** Список «кто голосовал» — только открытый опрос. */
  async voters(
    userId: string,
    conversationId: string,
    messageId: string,
  ): Promise<PollVotersResult> {
    if (!(await this.conversations.findMembership(conversationId, userId))) {
      throw DomainException.notFound('Conversation not found');
    }
    const message = await this.messages.findByIdInConversation(conversationId, messageId);
    if (!message || message.deletedAt) throw DomainException.notFound('Message not found');
    const snapshot = await this.polls.snapshotForMessage(messageId);
    if (!snapshot) throw DomainException.notFound('Poll not found');
    if (snapshot.row.anonymous) {
      throw DomainException.forbidden('Anonymous poll does not expose voters');
    }
    const members = await this.conversations.listMembers([conversationId]);
    const view = buildPollView(snapshot, userId, members);
    if (!view.resultsVisible) {
      throw DomainException.forbidden('Vote in the poll to see who voted');
    }
    const voters = await this.polls.voters(snapshot.row.id);
    const refs = await this.userProfiles.findRefs(voters.map((voter) => voter.userId));
    const byId = new Map(refs.map((ref) => [ref.id, ref]));
    const items = voters
      .map((voter) => ({
        user: byId.get(voter.userId) ?? fallbackRef(voter.userId),
        optionIds: voter.optionIds,
        votedAt: voter.votedAt.toISOString(),
      }))
      .sort((a, b) => a.user.displayName.localeCompare(b.user.displayName, 'ru'));
    return { items, total: items.length };
  }

  /** Excel-выгрузка: права и сборка — в PollExportService. */
  async export(
    userId: string,
    conversationId: string,
    messageId: string,
  ): Promise<{ buffer: Buffer; fileName: string }> {
    return this.exporter.build(userId, conversationId, messageId);
  }

  /** Свежие строка сообщения и состав участников для DTO-ответа. */
  private async fresh(
    messageId: string,
    conversationId: string,
    tx: TransactionClient,
  ): Promise<PollMutationResult> {
    const fresh = await this.messages.findByIdInConversation(conversationId, messageId, tx);
    if (!fresh) throw DomainException.notFound('Message not found');
    return {
      message: fresh,
      members: await this.conversations.listMembers([conversationId], tx),
    };
  }
}

function assertOpen(poll: PollRow): void {
  if (poll.closedAt !== null || (poll.closesAt !== null && poll.closesAt <= new Date())) {
    throw new DomainException(ErrorCode.CHAT_POLL_CLOSED, 'Poll is closed');
  }
}

function canModerate(poll: PollRow, userId: string, role: string): boolean {
  if (poll.authorId === userId) return true;
  if (poll.conversationType === 'direct') return false;
  return role === 'owner' || role === 'admin';
}
