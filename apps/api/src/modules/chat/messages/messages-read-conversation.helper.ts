import { CHAT_EVENTS, type ReadConversationResult } from '@nodus/contracts';

import type { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import type { ConversationsRepository } from '../conversations/conversations.repository.js';
import type { MessagesReadStateRepository } from './messages-read-state.repository.js';
import type { MessagesRepository } from './messages.repository.js';
import {
  assertTaskConversationAccess,
  normalizeTaskChatActor,
  type TaskChatActor,
} from './task-conversation-access.helper.js';
import type { ThreadParticipantsRepository } from './thread-participants.repository.js';
import type { ThreadReadsRepository } from './thread-reads.repository.js';

/** Зависимости транзакции квитанции прочтения (вынесено из `MessagesService`, I5). */
export interface ReadConversationDeps {
  repo: MessagesRepository;
  readState: MessagesReadStateRepository;
  conversations: ConversationsRepository;
  txRunner: TransactionRunner;
  eventBus: EventBus;
  threadParticipants: ThreadParticipantsRepository;
  threadReads: ThreadReadsRepository;
  taskChat?: TaskChatReader;
}

/**
 * Квитанция просмотров (#102 раунд 2, #971, #1127, #1516, #1714): синхронная проверка
 * доступа к задаче ДО транзакции, затем атомарное продвижение watermark (GREATEST),
 * расчёт точного остатка непрочитанного и outbox-событие `chat.message_read`.
 */
export async function executeReadConversation(
  deps: ReadConversationDeps,
  actorOrUserId: string | TaskChatActor,
  conversationId: string,
  upToSeq: number,
  threadRootId?: string,
): Promise<ReadConversationResult> {
  const actor = normalizeTaskChatActor(actorOrUserId);
  const userId = actor.id;
  await assertTaskConversationAccess(deps.conversations, deps.taskChat, conversationId, actor);
  return deps.txRunner.run(async (tx) => {
    // Блокируем строку членства (`FOR UPDATE`), чтобы сериализовать квитанции
    // с исключением участника (`removeMember`/`removeMembers`) и параллельными
    // `POST /read` одного пользователя — без TOCTOU-сирот в `thread_reads` (#1516).
    const isMember =
      typeof deps.readState.lockMembership === 'function'
        ? await deps.readState.lockMembership(conversationId, userId, tx)
        : Boolean(await deps.conversations.findMembership(conversationId, userId, tx));
    if (!isMember) throw DomainException.notFound('Conversation not found');
    const lastSeq = await deps.conversations.findLastSeq(conversationId, tx);
    if (lastSeq === null) throw DomainException.notFound('Conversation not found');
    let maxScopeSeq = lastSeq;
    if (threadRootId !== undefined) {
      const root = await deps.repo.findByIdInConversation(conversationId, threadRootId, tx);
      if (!root || root.threadRootId !== null) {
        throw DomainException.notFound('Thread root not found');
      }
      // Клампим квитанцию треда к фактическому MAX(seq) его ответов (#1516),
      // чтобы в thread_reads не попадал seq из ленты или чужого треда.
      if (typeof deps.repo.findMaxThreadSeq === 'function') {
        const maxThreadSeq = await deps.repo.findMaxThreadSeq(conversationId, threadRootId, tx);
        if (maxThreadSeq < maxScopeSeq) maxScopeSeq = maxThreadSeq;
      }
    }
    const requested = BigInt(upToSeq);
    const target = requested <= 0n ? 0n : maxScopeSeq < requested ? maxScopeSeq : requested;
    // В пустой беседе или пустом треде без ответов (target === 0) не двигаем
    // курсоры и не эмитим пустое событие `chat.message_read` (#1516).
    if (target === 0n) {
      const unread = await deps.conversations.unreadBucketsFor(conversationId, userId, tx);
      const unreadCount = unread.urgent + unread.important + unread.normal + unread.quiet;
      return { upToSeq: 0, lastSeq: Number(lastSeq), unreadCount, unread, readAt: null };
    }
    const { advanced, lastReadAt } = await deps.readState.advanceReadCursor(
      conversationId,
      userId,
      target,
      tx,
      // #971: квитанция треда двигает курсор беседы (бейдж непрочитанного),
      // но не курсор ленты — «Просмотрено» ленты не пересекает границу треда.
      {
        feed: threadRootId === undefined,
        ...(threadRootId !== undefined ? { threadRootId } : {}),
      },
    );
    let threadAdvanced = false;
    let threadParticipantAdvanced = false;
    let threadLastReadAt: Date | null = null;
    if (threadRootId !== undefined) {
      // Учитываем движение watermark наблюдателя треда: если отстал только он,
      // событие `chat.message_read` всё равно должно уйти и погасить бейдж/уведомления (#1677).
      threadParticipantAdvanced = await deps.threadParticipants.advanceReadCursor(
        threadRootId,
        userId,
        target,
        tx,
      );
      // Квитанция «Просмотрено» ответов треда (#971, #1516): пишется любому
      // участнику беседы, участие в треде (уведомления) не меняется.
      const threadResult = await deps.threadReads.advance(threadRootId, userId, target, tx);
      threadAdvanced = threadResult.advanced;
      threadLastReadAt = threadResult.lastReadAt;
    }
    // Остаток непрочитанного — тем же предикатом, что список бесед, в этой же транзакции (#1127).
    const unread = await deps.conversations.unreadBucketsFor(conversationId, userId, tx);
    const unreadCount = unread.urgent + unread.important + unread.normal + unread.quiet;
    let effectiveReadAt: Date | null = null;
    if (advanced || threadAdvanced || threadParticipantAdvanced) {
      effectiveReadAt =
        threadRootId !== undefined
          ? (threadLastReadAt ?? lastReadAt ?? new Date())
          : (lastReadAt ?? new Date());
      await deps.eventBus.emit(
        tx,
        CHAT_EVENTS.MESSAGE_READ,
        {
          conversationId,
          userId,
          upToSeq: Number(target),
          threadRootId: threadRootId ?? null,
          readAt: effectiveReadAt.toISOString(),
          unreadCount,
          unread,
          lastSeq: Number(lastSeq),
        },
        { actorId: userId, aggregateType: 'conversation', aggregateId: conversationId },
      );
    }
    return {
      upToSeq: Number(target),
      lastSeq: Number(lastSeq),
      unreadCount,
      unread,
      readAt: effectiveReadAt?.toISOString() ?? null,
    };
  });
}
