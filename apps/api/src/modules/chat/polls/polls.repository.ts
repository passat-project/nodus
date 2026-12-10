import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { PollDraft, PollOptionRow, PollRow, PollSnapshot } from './poll.types.js';

type PollWithRelations = Prisma.MessagePollGetPayload<{
  include: {
    options: true;
    votes: true;
    message: {
      select: {
        authorId: true;
        conversationId: true;
        conversation: { select: { type: true; title: true } };
      };
    };
  };
}>;

/**
 * Хранилище опросов (#1121): статический опрос + варианты + голоса. Все
 * записи — в транзакции вызывающего; чтение DTO — батчем по messageId.
 */
@Injectable()
export class PollsRepository {
  constructor(private readonly prisma: PrismaService) {}

  private client(tx?: TransactionClient): PrismaService | TransactionClient {
    return tx ?? this.prisma;
  }

  /** Создать опрос и варианты в транзакции отправки сообщения. */
  async createForMessage(
    tx: TransactionClient,
    messageId: string,
    draft: PollDraft,
    userId: string,
  ): Promise<void> {
    await tx.messagePoll.create({
      data: {
        id: draft.pollId,
        messageId,
        question: draft.question,
        multiple: draft.multiple,
        anonymous: draft.anonymous,
        revote: draft.revote,
        allowAddOptions: draft.allowAddOptions,
        closesAt: draft.closesAt,
        createdBy: userId,
        options: {
          create: draft.options.map((option, index) => ({
            id: option.id,
            text: option.text,
            sortOrder: index,
          })),
        },
      },
    });
  }

  /** Снимок одного опроса (DTO/экспорт). */
  async snapshotForMessage(
    messageId: string,
    tx?: TransactionClient,
  ): Promise<PollSnapshot | null> {
    const poll = await this.client(tx).messagePoll.findUnique({
      where: { messageId },
      include: {
        options: { orderBy: { sortOrder: 'asc' } },
        // Полностью детерминированный порядок голосов по первичному ключу (I7): свежие первыми.
        votes: { orderBy: [{ createdAt: 'desc' }, { optionId: 'asc' }, { userId: 'asc' }] },
        message: {
          select: {
            authorId: true,
            conversationId: true,
            conversation: { select: { type: true, title: true } },
          },
        },
      },
    });
    return poll ? this.toSnapshot(poll) : null;
  }

  /** Батч снимков для страницы ленты (без N+1). */
  async snapshotsForMessages(
    messageIds: string[],
    tx?: TransactionClient,
  ): Promise<Map<string, PollSnapshot>> {
    if (messageIds.length === 0) return new Map();
    const polls = await this.client(tx).messagePoll.findMany({
      where: { messageId: { in: messageIds } },
      include: {
        options: { orderBy: { sortOrder: 'asc' } },
        // Полностью детерминированный порядок голосов по первичному ключу (I7): свежие первыми.
        votes: { orderBy: [{ createdAt: 'desc' }, { optionId: 'asc' }, { userId: 'asc' }] },
        message: {
          select: {
            authorId: true,
            conversationId: true,
            conversation: { select: { type: true, title: true } },
          },
        },
      },
    });
    const map = new Map<string, PollSnapshot>();
    for (const poll of polls) map.set(poll.messageId, this.toSnapshot(poll));
    return map;
  }

  /** Заблокировать опрос на время голосования/закрытия (сериализация). */
  async lockForMessage(messageId: string, tx: TransactionClient): Promise<PollRow | null> {
    const rows = await tx.$queryRaw<PollRow[]>(Prisma.sql`
      SELECT
        p.id,
        p.message_id AS "messageId",
        p.question,
        p.multiple,
        p.anonymous,
        p.revote,
        p.allow_add_options AS "allowAddOptions",
        p.closes_at AS "closesAt",
        p.closed_at AS "closedAt",
        p.created_by AS "createdBy",
        p.created_at AS "createdAt",
        m.author_id AS "authorId",
        m.conversation_id AS "conversationId",
        m.deleted_at AS "deletedAt",
        c.type AS "conversationType",
        c.title AS "conversationTitle"
      FROM message_polls p
      JOIN messages m ON m.id = p.message_id
      JOIN conversations c ON c.id = m.conversation_id
      WHERE p.message_id = ${messageId}::uuid
      -- Блокируем и опрос, и сообщение: параллельное удаление не должно
      -- разойтись с голосом/правкой (TOCTOU, #1121).
      FOR UPDATE OF p, m
    `);
    return rows[0] ?? null;
  }

  async optionIds(pollId: string, tx?: TransactionClient): Promise<Set<string>> {
    const rows = await this.client(tx).messagePollOption.findMany({
      where: { pollId },
      select: { id: true },
    });
    return new Set(rows.map((row) => row.id));
  }

  async votesOfUser(
    pollId: string,
    userId: string,
    tx?: TransactionClient,
  ): Promise<Array<{ optionId: string }>> {
    return this.client(tx).messagePollVote.findMany({
      where: { pollId, userId },
      select: { optionId: true },
    });
  }

  /** Заменить голос: удалить прежние строки и вставить выбранные. */
  async replaceVotes(
    pollId: string,
    userId: string,
    optionIds: string[],
    tx: TransactionClient,
  ): Promise<void> {
    await tx.messagePollVote.deleteMany({ where: { pollId, userId } });
    if (optionIds.length === 0) return;
    await tx.messagePollVote.createMany({
      data: optionIds.map((optionId) => ({ pollId, optionId, userId })),
      skipDuplicates: true,
    });
  }

  async close(pollId: string, tx: TransactionClient): Promise<void> {
    await tx.messagePoll.update({
      where: { id: pollId },
      data: { closedAt: new Date() },
    });
  }

  /** Правка до первого голоса: настройки/вопрос + полная замена вариантов. */
  async edit(tx: TransactionClient, pollId: string, draft: PollDraft): Promise<void> {
    await tx.messagePoll.update({
      where: { id: pollId },
      data: {
        question: draft.question,
        multiple: draft.multiple,
        anonymous: draft.anonymous,
        revote: draft.revote,
        allowAddOptions: draft.allowAddOptions,
        closesAt: draft.closesAt,
      },
    });
    await tx.messagePollOption.deleteMany({ where: { pollId } });
    await tx.messagePollOption.createMany({
      data: draft.options.map((option, index) => ({
        id: option.id,
        pollId,
        text: option.text,
        sortOrder: index,
      })),
    });
  }

  /** Добавить вариант в открытый опрос (свой вариант участника). */
  async appendOption(tx: TransactionClient, option: PollOptionRow): Promise<void> {
    await tx.messagePollOption.create({
      data: {
        id: option.id,
        pollId: option.pollId,
        text: option.text,
        sortOrder: option.sortOrder,
        createdById: option.createdById,
      },
    });
  }

  /** Сколько своих вариантов участник уже добавил в опрос. */
  async countOptionsByAuthor(
    pollId: string,
    userId: string,
    tx?: TransactionClient,
  ): Promise<number> {
    return this.client(tx).messagePollOption.count({
      where: { pollId, createdById: userId },
    });
  }

  /** Обновить только payload-снапшот (без «изменено»): добавленный вариант. */
  async updatePayload(tx: TransactionClient, messageId: string, payload: object): Promise<void> {
    await tx.message.update({
      where: { id: messageId },
      data: { payload: payload as Prisma.InputJsonValue },
    });
  }

  /** Обновить текст/снимок сообщения-опроса (правка до голосов). */
  async updateMessageSnapshot(
    tx: TransactionClient,
    messageId: string,
    text: string,
    payload: object,
  ): Promise<void> {
    await tx.message.update({
      where: { id: messageId },
      // Без editedAt: правка опроса не должна зажигать «изменено»/непрочитанное
      // (решение #1121); снимок payload обновляется молча.
      data: { text, payload: payload as Prisma.InputJsonValue },
    });
  }

  async countVotes(pollId: string, tx?: TransactionClient): Promise<number> {
    return this.client(tx).messagePollVote.count({ where: { pollId } });
  }

  /** Голоса по сотрудникам — для списка «кто голосовал» и Excel. */

  private toSnapshot(poll: PollWithRelations): PollSnapshot {
    return {
      row: {
        id: poll.id,
        messageId: poll.messageId,
        question: poll.question,
        multiple: poll.multiple,
        anonymous: poll.anonymous,
        revote: poll.revote,
        allowAddOptions: poll.allowAddOptions,
        closesAt: poll.closesAt,
        closedAt: poll.closedAt,
        createdBy: poll.createdBy,
        authorId: poll.message.authorId,
        conversationType: poll.message.conversation.type,
        conversationTitle: poll.message.conversation.title,
        conversationId: poll.message.conversationId,
        createdAt: poll.createdAt,
      },
      options: poll.options.map((option) => ({
        id: option.id,
        pollId: option.pollId,
        text: option.text,
        sortOrder: option.sortOrder,
        createdById: option.createdById,
      })),
      votes: poll.votes.map((vote) => ({
        pollId: vote.pollId,
        optionId: vote.optionId,
        userId: vote.userId,
        createdAt: vote.createdAt,
      })),
    };
  }
}
