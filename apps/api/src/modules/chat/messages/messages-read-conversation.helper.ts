import {
  CHAT_EVENTS,
  type ChatMessage,
  type ListMessagesQuery,
  type Paginated,
  type ReadConversationResult,
} from '@nodus/contracts';
import { z } from 'zod';

import type { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import { decodeCursor, encodeCursor } from '../../../core/pagination/cursor.util.js';
import { AiPrivacyContext } from '../../../core/privacy/ai-privacy-context.js';
import type { LetterChatReader } from '../../correspondence/ports/letter-chat-reader.port.js';
import type { ProjectChatReader, ProjectReader } from '../../projects/ports/project-reader.port.js';
import type { TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import type {
  ConversationsRepository,
  MemberRow,
} from '../conversations/conversations.repository.js';
import { emitConversationUserState } from '../conversations/conversation-direct.helper.js';
import type { ConversationMembersRepository } from '../conversations/conversation-members.repository.js';
import { resolveConversationReadAccess } from '../conversations/conversation-read-access.helper.js';
import type { MessageDtoMapper } from './message-dto.mapper.js';
import type { MessageRow } from './message-row.js';
import type { MessagesReadStateRepository } from './messages-read-state.repository.js';
import { isConfidentialConversation } from './messages-send-prepare.js';
import type { MessagesRepository } from './messages.repository.js';
import { warmMissingPreviews } from './preview-warmup.js';
import { assertProjectConversationAccess } from './project-conversation-access.helper.js';
import {
  assertTaskConversationAccess,
  normalizeTaskChatActor,
  type TaskChatActor,
} from './task-conversation-access.helper.js';
import type { ThreadParticipantsRepository } from './thread-participants.repository.js';
import type { ThreadReadsRepository } from './thread-reads.repository.js';
import type { ThumbnailQueue } from './thumbnail.queue.js';

const messageCursorSchema = z.object({ s: z.number().int().positive() });

/** Зависимости чтения страницы сообщений (вынесено из `MessagesService`, I5). */
export interface ListMessagesDeps {
  repo: MessagesRepository;
  conversations: ConversationsRepository;
  mapper: MessageDtoMapper;
  thumbnailQueue: ThumbnailQueue;
  projectChat: ProjectChatReader;
  taskChat?: TaskChatReader;
  letterChat?: LetterChatReader;
  projectReader?: ProjectReader;
}

/**
 * Страница ленты/треда (ASC в странице, курсор назад по seq) с проверкой членства,
 * прав доступа к задаче, решающего, «Ленты» проекта и облачного ИИ-контекста.
 */
export async function executeListMessages(
  deps: ListMessagesDeps,
  actorOrUserId: string | TaskChatActor,
  conversationId: string,
  query: ListMessagesQuery,
): Promise<Paginated<ChatMessage>> {
  const actor = normalizeTaskChatActor(actorOrUserId);
  const userId = actor.id;
  await resolveConversationReadAccess(
    {
      conversations: deps.conversations,
      projectChat: deps.projectChat,
      taskChat: deps.taskChat,
      letterChat: deps.letterChat,
    },
    actor,
    conversationId,
  );
  if (AiPrivacyContext.shouldExcludeConfidential()) {
    const confidential = await isConfidentialConversation(
      deps.conversations,
      deps.letterChat,
      deps.taskChat,
      conversationId,
      undefined,
      deps.projectReader,
    );
    if (confidential) throw DomainException.notFound('Conversation not found');
  }
  const beforeSeq = query.cursor ? BigInt(decodeCursor(query.cursor, messageCursorSchema).s) : null;
  const { rows, hasMore } = await deps.repo.listPage(conversationId, {
    limit: query.limit,
    beforeSeq,
    threadRootId: query.threadRootId ?? null,
  });
  const [members, convMeta] = await Promise.all([
    deps.conversations.listMembers([conversationId]),
    typeof deps.conversations.findTypeAndPermissions === 'function'
      ? deps.conversations.findTypeAndPermissions(conversationId)
      : Promise.resolve(null),
  ]);
  const items = await deps.mapper.toDtos(rows, {
    viewerId: userId,
    members,
    ...(convMeta?.type ? { conversationType: convMeta.type } : {}),
  });
  warmMissingPreviews(items, deps.thumbnailQueue);
  const oldest = query.threadRootId ? rows.find((row) => row.id !== query.threadRootId) : rows[0];
  return {
    items,
    nextCursor: hasMore && oldest ? encodeCursor({ s: Number(oldest.seq) }) : null,
  };
}

/** Живые сообщения беседы по id для окна перехода и карточки итога (#380, #1916):
 *  доступно участникам беседы, решающим шага задачи (#433) и читателям «Ленты» проекта (#456). */
export async function executeLookupMessages(
  deps: Pick<ReadConversationDeps, 'repo' | 'conversations' | 'txRunner' | 'taskChat'> &
    Partial<Pick<ListMessagesDeps, 'projectChat' | 'letterChat' | 'projectReader'>>,
  actorOrUserId: string | TaskChatActor,
  conversationId: string,
  messageIds: readonly string[],
): Promise<{ messages: MessageRow[]; members: MemberRow[] }> {
  const actor = normalizeTaskChatActor(actorOrUserId);
  await resolveConversationReadAccess(
    {
      conversations: deps.conversations,
      projectChat: deps.projectChat,
      taskChat: deps.taskChat,
      letterChat: deps.letterChat,
    },
    actor,
    conversationId,
  );
  if (AiPrivacyContext.shouldExcludeConfidential()) {
    const confidential = await isConfidentialConversation(
      deps.conversations,
      deps.letterChat,
      deps.taskChat,
      conversationId,
      undefined,
      deps.projectReader,
    );
    if (confidential) throw DomainException.notFound('Conversation not found');
  }
  return deps.txRunner.run(async (tx) => {
    return {
      messages: await deps.repo.findLiveByIdsInConversation(conversationId, messageIds, tx),
      members: await deps.conversations.listMembers([conversationId], tx),
    };
  });
}

/** Зависимости транзакции квитанции прочтения (вынесено из `MessagesService`, I5). */
export interface ReadConversationDeps {
  repo: MessagesRepository;
  readState: MessagesReadStateRepository;
  conversations: ConversationsRepository;
  memberships: ConversationMembersRepository;
  txRunner: TransactionRunner;
  eventBus: EventBus;
  threadParticipants: ThreadParticipantsRepository;
  threadReads: ThreadReadsRepository;
  projectChat?: ProjectChatReader;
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
  await assertProjectConversationAccess(
    deps.conversations,
    deps.projectChat,
    conversationId,
    actor,
  );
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
    // Прочтение/открытие беседы или треда снимает «Посмотреть позже» (#1960),
    // в том числе при повторном открытии уже прочитанной беседы (target может быть 0).
    const clearedSnooze = await deps.memberships.clearSnoozedForUser(conversationId, userId, tx);
    if (clearedSnooze) {
      await emitConversationUserState(deps.eventBus, tx, userId, conversationId);
    }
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
      const state =
        typeof deps.conversations.unreadStateFor === 'function'
          ? await deps.conversations.unreadStateFor(conversationId, userId, tx)
          : {
              unread: await deps.conversations.unreadBucketsFor(conversationId, userId, tx),
              unreadMentionsCount: undefined,
            };
      const unread = state.unread;
      const unreadCount = unread.urgent + unread.important + unread.normal + unread.quiet;
      return {
        upToSeq: 0,
        lastSeq: Number(lastSeq),
        unreadCount,
        unread,
        ...(state.unreadMentionsCount !== undefined
          ? { unreadMentionsCount: state.unreadMentionsCount }
          : {}),
        readAt: null,
      };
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
    // Остаток непрочитанного (бакеты + упоминания) — тем же предикатом, что список бесед, в этой же транзакции (#1127, #1845).
    const unreadState =
      typeof deps.conversations.unreadStateFor === 'function'
        ? await deps.conversations.unreadStateFor(conversationId, userId, tx)
        : {
            unread: await deps.conversations.unreadBucketsFor(conversationId, userId, tx),
            unreadMentionsCount: undefined,
          };
    const unread = unreadState.unread;
    const unreadMentionsCount = unreadState.unreadMentionsCount;
    const unreadCount = unread.urgent + unread.important + unread.normal + unread.quiet;
    let effectiveReadAt: Date | null = null;
    if (advanced || threadAdvanced || threadParticipantAdvanced) {
      effectiveReadAt =
        threadRootId !== undefined
          ? (threadLastReadAt ?? lastReadAt ?? new Date())
          : (lastReadAt ?? new Date());
      // #1880: при первом чужом прочтении последнего корневого сообщения передаём
      // служебный `notifyAuthorId`, чтобы gateway обновил галочку автора в списке чатов,
      // даже если он переключился в другую беседу (вырезается gateway до отправки клиенту).
      const notifyAuthorId =
        threadRootId === undefined &&
        advanced &&
        typeof deps.readState.findFirstReaderNotifyAuthorId === 'function'
          ? await deps.readState.findFirstReaderNotifyAuthorId(
              conversationId,
              userId,
              target,
              effectiveReadAt,
              tx,
            )
          : null;
      const readConvMeta =
        typeof deps.conversations.findTypeAndPermissions === 'function'
          ? await deps.conversations.findTypeAndPermissions(conversationId, tx)
          : null;
      const readTaskId =
        readConvMeta?.type === 'task' && readConvMeta.taskId ? readConvMeta.taskId : null;
      await deps.eventBus.emit(
        tx,
        CHAT_EVENTS.MESSAGE_READ,
        {
          conversationId,
          ...(readTaskId ? { taskId: readTaskId } : {}),
          userId,
          upToSeq: Number(target),
          threadRootId: threadRootId ?? null,
          readAt: effectiveReadAt.toISOString(),
          unreadCount,
          unread,
          ...(unreadMentionsCount !== undefined ? { unreadMentionsCount } : {}),
          lastSeq: Number(lastSeq),
          ...(notifyAuthorId ? { notifyAuthorId } : {}),
        },
        { actorId: userId, aggregateType: 'conversation', aggregateId: conversationId },
      );
    }
    return {
      upToSeq: Number(target),
      lastSeq: Number(lastSeq),
      unreadCount,
      unread,
      ...(unreadMentionsCount !== undefined ? { unreadMentionsCount } : {}),
      readAt: effectiveReadAt?.toISOString() ?? null,
    };
  });
}
