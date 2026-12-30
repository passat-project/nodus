import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  CHAT_EVENTS,
  cleanPollText,
  ErrorCode,
  pollTextDuplicateKey,
  type PollOptionAddBody,
} from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  PROJECT_CHAT_READER,
  type ProjectChatReader,
} from '../../projects/ports/project-reader.port.js';
import { TASK_CHAT_READER, type TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import { ConversationsRepository } from '../conversations/conversations.repository.js';
import { MessagesRepository } from '../messages/messages.repository.js';
import { assertProjectConversationAccess } from '../messages/project-conversation-access.helper.js';
import {
  assertTaskConversationAccess,
  normalizeTaskChatActor,
  type TaskChatActor,
} from '../messages/task-conversation-access.helper.js';
import { buildPollBlock } from './poll-draft.js';
import { assertPollOpen, MAX_POLL_OPTIONS, MAX_POLL_OPTIONS_PER_USER } from './poll-rules.js';
import { PollsRepository } from './polls.repository.js';
import type { PollMutationResult } from './polls.service.js';
import type { PollDraft } from './poll.types.js';

/**
 * Свои варианты ответов в опросах (#1121): любой участник открытого опроса
 * добавляет вариант — он сразу виден всем. Ограничения: 12 вариантов всего,
 * 3 от одного участника, дубли без учёта регистра и невидимых символов.
 */
@Injectable()
export class PollOptionsService {
  constructor(
    private readonly polls: PollsRepository,
    private readonly messages: MessagesRepository,
    private readonly conversations: ConversationsRepository,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    // #1714: синхронная проверка видимости задачи для бесед `type === 'task'` до транзакции.
    @Optional() @Inject(TASK_CHAT_READER) private readonly taskChat?: TaskChatReader,
    // #2038: синхронная проверка видимости проекта для проектных бесед до транзакции.
    @Optional() @Inject(PROJECT_CHAT_READER) private readonly projectChat?: ProjectChatReader,
  ) {}

  async addOption(
    actorOrUserId: string | TaskChatActor,
    conversationId: string,
    messageId: string,
    body: PollOptionAddBody,
  ): Promise<PollMutationResult> {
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
      if (!(await this.conversations.findMembership(conversationId, userId, tx))) {
        throw DomainException.notFound('Conversation not found');
      }
      const message = await this.messages.findByIdInConversation(conversationId, messageId, tx);
      if (!message || message.deletedAt) throw DomainException.notFound('Message not found');
      const poll = await this.polls.lockForMessage(messageId, tx);
      if (!poll) throw DomainException.notFound('Poll not found');
      if (poll.deletedAt) throw DomainException.notFound('Message not found');
      assertPollOpen(poll);
      if (poll.anonymous || !poll.allowAddOptions) {
        throw new DomainException(
          ErrorCode.CHAT_POLL_ADD_OPTION_DISABLED,
          'Adding options is disabled for this poll',
        );
      }
      const snapshot = await this.polls.snapshotForMessage(messageId, tx);
      if (!snapshot) throw DomainException.notFound('Poll not found');
      if (snapshot.options.length >= MAX_POLL_OPTIONS) {
        throw new DomainException(ErrorCode.CHAT_POLL_OPTIONS_LIMIT, 'Poll already has 12 options');
      }
      if (
        (await this.polls.countOptionsByAuthor(poll.id, userId, tx)) >= MAX_POLL_OPTIONS_PER_USER
      ) {
        throw new DomainException(
          ErrorCode.CHAT_POLL_USER_OPTIONS_LIMIT,
          'User already added the maximum number of options',
        );
      }
      const text = cleanPollText(body.text);
      const normalized = pollTextDuplicateKey(text);
      if (snapshot.options.some((option) => pollTextDuplicateKey(option.text) === normalized)) {
        throw new DomainException(
          ErrorCode.CHAT_POLL_OPTION_DUPLICATE,
          'Poll option already exists',
        );
      }
      const sortOrder =
        snapshot.options.reduce((max, option) => Math.max(max, option.sortOrder), -1) + 1;
      const option = {
        id: randomUUID(),
        pollId: poll.id,
        text,
        sortOrder,
        createdById: userId,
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
        allowAddOptions: poll.allowAddOptions,
        closesAt: poll.closesAt,
      };
      await this.polls.updatePayload(tx, messageId, buildPollBlock(draft));
      await this.eventBus.emit(
        tx,
        CHAT_EVENTS.POLL_EDITED,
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
