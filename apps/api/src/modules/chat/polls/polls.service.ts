import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  CHAT_EVENTS,
  ErrorCode,
  type PollEditBody,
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
  LETTER_CHAT_READER,
  type LetterChatReader,
} from '../../correspondence/ports/letter-chat-reader.port.js';
import {
  PROJECT_CHAT_READER,
  type ProjectChatReader,
} from '../../projects/ports/project-reader.port.js';
import { TASK_CHAT_READER, type TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import { resolveConversationReadAccess } from '../conversations/conversation-read-access.helper.js';
import {
  ConversationsRepository,
  type MemberRow,
} from '../conversations/conversations.repository.js';
import { fallbackRef } from '../messages/message-reply-preview.js';
import type { MessageRow } from '../messages/message-row.js';
import { MessagesRepository } from '../messages/messages.repository.js';
import {
  assertTaskConversationAccess,
  normalizeTaskChatActor,
  type TaskChatActor,
} from '../messages/task-conversation-access.helper.js';
import { buildPollBlock, buildPollDraft } from './poll-draft.js';
import { assertPollOpen } from './poll-rules.js';
import { buildPollView } from './poll-dto.js';
import { PollExportService } from './poll-export.service.js';
import { PollsRepository } from './polls.repository.js';
import type { PollRow } from './poll.types.js';

export interface PollMutationResult {
  message: MessageRow;
  members: MemberRow[];
  /** Семантический no-op (повторный отзыв/закрытие): аудит не пишем. */
  noop?: boolean;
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
    // #1714: синхронная проверка видимости задачи для бесед `type === 'task'` до транзакции.
    @Optional() @Inject(TASK_CHAT_READER) private readonly taskChat?: TaskChatReader,
    @Optional() @Inject(PROJECT_CHAT_READER) private readonly projectChat?: ProjectChatReader,
    @Optional() @Inject(LETTER_CHAT_READER) private readonly letterChat?: LetterChatReader,
  ) {}

  /** Голос/переголосование: итоговый набор вариантов. */
  async vote(
    actorOrUserId: string | TaskChatActor,
    conversationId: string,
    messageId: string,
    body: PollVoteBody,
  ): Promise<PollMutationResult> {
    const userId = await this.requireTaskAccess(actorOrUserId, conversationId);
    return this.txRunner.run(async (tx) => {
      const { poll } = await this.lockMemberPoll(tx, conversationId, userId, messageId);
      assertPollOpen(poll);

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
        {
          actorId: poll.anonymous ? null : userId,
          aggregateType: 'conversation',
          aggregateId: conversationId,
        },
      );
      return this.fresh(messageId, conversationId, tx);
    });
  }

  /** Отмена своего голоса: удалить все выборы зрителя (переголосование
   *  разрешено настройкой). Повтор без голоса — идемпотентный no-op. */
  async withdrawVote(
    actorOrUserId: string | TaskChatActor,
    conversationId: string,
    messageId: string,
  ): Promise<PollMutationResult> {
    const userId = await this.requireTaskAccess(actorOrUserId, conversationId);
    return this.txRunner.run(async (tx) => {
      const { poll } = await this.lockMemberPoll(tx, conversationId, userId, messageId);
      assertPollOpen(poll);
      const existing = await this.polls.votesOfUser(poll.id, userId, tx);
      if (existing.length === 0)
        return { ...(await this.fresh(messageId, conversationId, tx)), noop: true };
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
        {
          actorId: poll.anonymous ? null : userId,
          aggregateType: 'conversation',
          aggregateId: conversationId,
        },
      );
      return this.fresh(messageId, conversationId, tx);
    });
  }

  /** Досрочное закрытие: автор или админ/владелец беседы (в личной — автор). */
  async close(
    actorOrUserId: string | TaskChatActor,
    conversationId: string,
    messageId: string,
  ): Promise<PollMutationResult> {
    const userId = await this.requireTaskAccess(actorOrUserId, conversationId);
    return this.txRunner.run(async (tx) => {
      const { membership, poll } = await this.lockMemberPoll(tx, conversationId, userId, messageId);
      if (!canModerate(poll, userId, membership.role)) {
        throw DomainException.forbidden('Only the author or a chat admin can close the poll');
      }
      if (poll.closedAt !== null || (poll.closesAt !== null && poll.closesAt <= new Date())) {
        // Идемпотентность: повторное закрытие возвращает текущее состояние.
        return { ...(await this.fresh(messageId, conversationId, tx)), noop: true };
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
    actorOrUserId: string | TaskChatActor,
    conversationId: string,
    messageId: string,
    body: PollEditBody,
  ): Promise<PollMutationResult> {
    const userId = await this.requireTaskAccess(actorOrUserId, conversationId);
    return this.txRunner.run(async (tx) => {
      const { poll } = await this.lockMemberPoll(tx, conversationId, userId, messageId);
      assertPollOpen(poll);
      if (poll.authorId !== userId) {
        throw DomainException.forbidden('Only the poll author can edit it');
      }
      if ((await this.polls.countVotes(poll.id, tx)) > 0) {
        throw new DomainException(
          ErrorCode.CHAT_POLL_EDIT_LOCKED,
          'Poll cannot be edited after the first vote',
        );
      }
      // Для уже существующего опроса в личной переписке анонимность по-прежнему запрещена (#1793).
      const effectiveBody =
        poll.conversationType === 'direct' ? { ...body, anonymous: false } : body;
      const draft = buildPollDraft(effectiveBody, poll.id);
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

  /** Список «кто голосовал» — только открытый опрос; доступен участнику беседы,
   *  решающему задачи (#433) и читателю «Ленты» проекта (#456, #1916). */
  async voters(
    actorOrUserId: string | TaskChatActor,
    conversationId: string,
    messageId: string,
  ): Promise<PollVotersResult> {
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
    // Голоса — из уже прочитанного снимка (без второго запроса к БД).
    // Сортировка вариантов детерминирована по sortOrder; votedAt — самый свежий
    // голос участника (срез приходит с orderBy createdAt desc, I7).
    const optionOrder = new Map(snapshot.options.map((option, index) => [option.id, index]));
    const grouped = new Map<string, { userId: string; optionIds: string[]; votedAt: Date }>();
    for (const vote of snapshot.votes) {
      const existing = grouped.get(vote.userId);
      if (existing) {
        existing.optionIds.push(vote.optionId);
        if (vote.createdAt.getTime() > existing.votedAt.getTime()) {
          existing.votedAt = vote.createdAt;
        }
      } else {
        grouped.set(vote.userId, {
          userId: vote.userId,
          optionIds: [vote.optionId],
          votedAt: vote.createdAt,
        });
      }
    }
    const voters = [...grouped.values()];
    const voterIds = new Set(voters.map((voter) => voter.userId));
    // «Не голосовали» — только действующие участники беседы (как в Excel, #1359).
    const activeIds = await this.userProfiles.filterActiveUserIds(
      members.map((member) => member.userId),
    );
    const nonVoterIds = activeIds.filter((id) => !voterIds.has(id));
    const refs = await this.userProfiles.findRefs([...new Set([...voterIds, ...nonVoterIds])]);
    const byId = new Map(refs.map((ref) => [ref.id, ref]));
    const items = voters
      .map((voter) => ({
        user: byId.get(voter.userId) ?? fallbackRef(voter.userId),
        optionIds: [...voter.optionIds].sort(
          (a, b) => (optionOrder.get(a) ?? 0) - (optionOrder.get(b) ?? 0),
        ),
        votedAt: voter.votedAt.toISOString(),
      }))
      .sort((a, b) => a.user.displayName.localeCompare(b.user.displayName, 'ru'));
    const nonVoters = nonVoterIds
      .map((id) => byId.get(id))
      .filter((ref): ref is NonNullable<typeof ref> => ref !== undefined)
      .sort((a, b) => a.displayName.localeCompare(b.displayName, 'ru'));
    return { items, total: items.length, nonVoters };
  }

  /** Excel-выгрузка: права и сборка — в PollExportService. */
  async export(
    actorOrUserId: string | TaskChatActor,
    conversationId: string,
    messageId: string,
  ): Promise<{ buffer: Buffer; fileName: string }> {
    return this.exporter.build(actorOrUserId, conversationId, messageId);
  }

  /** Проверяет членство, живое сообщение и блокирует строку опроса внутри транзакции. */
  private async lockMemberPoll(
    tx: TransactionClient,
    conversationId: string,
    userId: string,
    messageId: string,
  ): Promise<{ membership: { role: string }; poll: PollRow }> {
    const membership = await this.conversations.findMembership(conversationId, userId, tx);
    if (!membership) throw DomainException.notFound('Conversation not found');
    const message = await this.messages.findByIdInConversation(conversationId, messageId, tx);
    if (!message || message.deletedAt) throw DomainException.notFound('Message not found');
    const poll = await this.polls.lockForMessage(messageId, tx);
    if (!poll) throw DomainException.notFound('Poll not found');
    if (poll.deletedAt) throw DomainException.notFound('Message not found');
    return { membership, poll };
  }

  /** Нормализует актора и синхронно проверяет видимость задачи для беседы `type === 'task'` (#1714). */
  private async requireTaskAccess(
    actorOrUserId: string | TaskChatActor,
    conversationId: string,
  ): Promise<string> {
    const actor = normalizeTaskChatActor(actorOrUserId);
    await assertTaskConversationAccess(this.conversations, this.taskChat, conversationId, actor);
    return actor.id;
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

function canModerate(poll: PollRow, userId: string, role: string): boolean {
  if (poll.authorId === userId) return true;
  if (poll.conversationType === 'direct') return false;
  return role === 'owner' || role === 'admin';
}
