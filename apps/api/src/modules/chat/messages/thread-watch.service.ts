import { Inject, Injectable, Optional } from '@nestjs/common';
import type { ThreadState } from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import {
  PROJECT_CHAT_READER,
  type ProjectChatReader,
} from '../../projects/ports/project-reader.port.js';
import { TASK_CHAT_READER, type TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import { ConversationsRepository } from '../conversations/conversations.repository.js';
import { MessagesRepository } from './messages.repository.js';
import { assertProjectConversationAccess } from './project-conversation-access.helper.js';
import {
  assertTaskConversationAccess,
  normalizeTaskChatActor,
  type TaskChatActor,
} from './task-conversation-access.helper.js';
import { ThreadParticipantsRepository } from './thread-participants.repository.js';
import { UnreadAnchorsRepository } from './unread-anchors.repository.js';

/**
 * Наблюдение трэдов (раунд 3): watch-toggle и состояния трэдов для точки
 * «есть новые». Выделено из MessageActionsService (I5: один файл = одна
 * ответственность).
 */
@Injectable()
export class ThreadWatchService {
  constructor(
    private readonly messages: MessagesRepository,
    private readonly conversations: ConversationsRepository,
    private readonly txRunner: TransactionRunner,
    private readonly threadParticipants: ThreadParticipantsRepository,
    // #1714: синхронная проверка видимости задачи для бесед `type === 'task'` до транзакции.
    @Optional() @Inject(TASK_CHAT_READER) private readonly taskChat?: TaskChatReader,
    // #2038: синхронная проверка видимости проекта для проектных бесед до транзакции.
    @Optional() @Inject(PROJECT_CHAT_READER) private readonly projectChat?: ProjectChatReader,
    // #1845: непросмотренные реакции по тредам (в конце списка для совместимости позиционных тестов).
    @Optional() private readonly unreadAnchors?: UnreadAnchorsRepository,
  ) {}

  // ===== Треды: наблюдение и состояния (раунд 3) =====

  /**
   * Состояния трэдов беседы для текущего пользователя: строка на каждый трэд,
   * где он наблюдатель (автор корня / реплай / кнопка / @). Точка «есть новые»
   * на посте и счётчик новым тоном — только по этим данным.
   */
  async threadStates(
    actorOrUserId: string | TaskChatActor,
    conversationId: string,
  ): Promise<ThreadState[]> {
    const actor = normalizeTaskChatActor(actorOrUserId);
    const userId = actor.id;
    if (!(await this.conversations.findMembership(conversationId, userId))) {
      throw DomainException.notFound('Conversation not found');
    }
    await assertTaskConversationAccess(this.conversations, this.taskChat, conversationId, actor);
    await assertProjectConversationAccess(
      this.conversations,
      this.projectChat,
      conversationId,
      actor,
    );
    const [states, reactionCounts] = await Promise.all([
      this.threadParticipants.states(conversationId, userId),
      this.unreadAnchors
        ? this.unreadAnchors.threadReactionCounts(conversationId, userId)
        : Promise.resolve(new Map<string, number>()),
    ]);
    if (reactionCounts.size === 0) return states;
    const seen = new Set<string>();
    const merged: ThreadState[] = states.map((s) => {
      seen.add(s.threadRootId);
      const reactions = reactionCounts.get(s.threadRootId) ?? 0;
      return reactions > 0 ? { ...s, unreadReactionsCount: reactions } : s;
    });
    for (const [threadRootId, count] of reactionCounts) {
      if (!seen.has(threadRootId) && count > 0) {
        merged.push({
          threadRootId,
          watched: false,
          unreadCount: 0,
          unreadReactionsCount: count,
        });
      }
    }
    return merged;
  }

  /**
   * Toggle наблюдения (кнопка «Следить/Перестать» в шапке окна треда):
   * нет строки участия → добавить watcher; есть → снять наблюдение (строка
   * удаляется целиком — реплай/@ добавят снова при следующем событии).
   * Идемпотентность пары (пользователь, трэд) держит PK; повтор запроса с тем
   * же Idempotency-Key возвращает первый результат (Redis-интерсептор).
   */
  async watchThread(
    actorOrUserId: string | TaskChatActor,
    conversationId: string,
    threadRootId: string,
  ): Promise<{ watching: boolean }> {
    const actor = normalizeTaskChatActor(actorOrUserId);
    const userId = actor.id;
    // Строго ДО транзакции: синхронная проверка видимости задачи (#1714) и проекта (#2038).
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
      const root = await this.messages.findByIdInConversation(conversationId, threadRootId, tx);
      if (!root || root.threadRootId !== null) {
        throw DomainException.notFound('Thread root not found');
      }
      if (root.kind === 'system') {
        throw DomainException.forbidden('Cannot watch a thread on system messages');
      }
      const watching = await this.threadParticipants.findLastRead(threadRootId, userId, tx);
      if (watching === null) {
        // При ручной подписке «Следить» ставим watermark на текущий хвост треда,
        // чтобы уже существующие старые ответы не вспыхнули непрочитанными (#1677).
        const maxThreadSeq = await this.messages.findMaxThreadSeq(conversationId, threadRootId, tx);
        await this.threadParticipants.upsert(threadRootId, userId, 'watcher', tx, maxThreadSeq);
        return { watching: true };
      }
      await this.threadParticipants.delete(threadRootId, userId, tx);
      return { watching: false };
    });
  }
}
