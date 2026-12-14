import { z } from 'zod';
import {
  CHAT_EVENTS,
  type ConversationListItem,
  type CreateConversationBody,
  type ListConversationsQuery,
  type Paginated,
  type UserRef,
} from '@nodus/contracts';

import { escapeLikePattern } from '../../../core/database/like-pattern.js';
import type { TransactionRunner } from '../../../core/database/transaction-runner.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import { decodeCursor, encodeCursor } from '../../../core/pagination/cursor.util.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { LetterChatReader } from '../../correspondence/ports/letter-chat-reader.port.js';
import type { TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import { mergePermissions } from '../permissions.js';
import type { ConversationItemMapper } from './conversation-item.mapper.js';
import type { ConversationListCursor } from './conversations-list.select.js';
import type { ConversationsWriteRepository } from './conversations-write.repository.js';
import type { ConversationsRepository } from './conversations.repository.js';

/** Потолок сущностных совпадений в поиске бесед (#956). */
const SEARCH_ENTITY_LIMIT = 200;

const conversationCursorSchema = z.object({
  at: z.string().nullable(),
  id: z.string().uuid(),
  rank: z.number().int().min(0).max(1).optional(),
});

/** Зависимости выборки страницы списка бесед (вынесено из `ConversationsService`, I5). */
export interface ListConversationsDeps {
  repo: ConversationsRepository;
  items: ConversationItemMapper;
  userProfiles: UserProfileReader;
  taskChat: TaskChatReader;
  letterChat: LetterChatReader;
}

/** Выполняет поиск, пагинацию и гидратацию страницы списка бесед пользователя. */
export async function executeListConversations(
  deps: ListConversationsDeps,
  actorOrUserId: string | { id: string; permissions: readonly string[] },
  query: Omit<ListConversationsQuery, 'scope' | 'includeClosed' | 'unreadOnly'> &
    Partial<Pick<ListConversationsQuery, 'scope' | 'includeClosed' | 'unreadOnly'>>,
): Promise<Paginated<ConversationListItem>> {
  const userId = typeof actorOrUserId === 'string' ? actorOrUserId : actorOrUserId.id;
  const viewerPermissions =
    typeof actorOrUserId === 'string' ? undefined : actorOrUserId.permissions;
  let searchTitle: string | undefined;
  let searchUserIds: string[] | undefined;
  let searchTaskIds: string[] | undefined;
  let searchLetterIds: string[] | undefined;
  if (query.search) {
    searchTitle = escapeLikePattern(query.search);
    const [users, taskIds, letterIds] = await Promise.all([
      deps.userProfiles.searchByDisplayName(query.search, 100),
      deps.taskChat.searchIds(query.search, SEARCH_ENTITY_LIMIT),
      deps.letterChat.searchIds(query.search, SEARCH_ENTITY_LIMIT),
    ]);
    searchUserIds = users.map((ref) => ref.id);
    searchTaskIds = taskIds;
    searchLetterIds = letterIds;
  }
  const cursor = query.cursor ? decodeCursor(query.cursor, conversationCursorSchema) : undefined;
  const rows = await deps.repo.listForUser(userId, {
    limit: query.limit,
    cursor: cursor as ConversationListCursor | undefined,
    searchTitle,
    searchUserIds,
    searchTaskIds,
    searchLetterIds,
    scope: query.scope,
    includeClosed: query.includeClosed,
    unreadOnly: query.unreadOnly,
  });
  const hasMore = rows.length > query.limit;
  const page = hasMore ? rows.slice(0, query.limit) : rows;
  const members = await deps.repo.listMembers(page.map((row) => row.id));
  const ids = [...new Set(members.map((m) => m.userId))];
  const refs = new Map<string, UserRef>();
  for (const ref of await deps.userProfiles.findRefs(ids)) refs.set(ref.id, ref);
  const items = await deps.items.toItems(page, {
    viewerId: userId,
    viewerPermissions,
    members,
    refs,
  });
  const last = page.at(-1);
  return {
    items,
    nextCursor:
      hasMore && last
        ? encodeCursor({
            at: last.last_activity_at?.toISOString() ?? null,
            id: last.id,
            ...(query.search && last.search_match
              ? { rank: last.search_match === 'member' ? 1 : 0 }
              : {}),
          })
        : null,
  };
}

/** Создаёт группу/канал в транзакции с фильтрацией активных участников и outbox-событиями (I5). */
export async function executeCreateGroupConversation(
  deps: {
    writes: ConversationsWriteRepository;
    txRunner: TransactionRunner;
    eventBus: EventBus;
    userProfiles: UserProfileReader;
  },
  userId: string,
  body: CreateConversationBody,
): Promise<string> {
  const active = new Set(await deps.userProfiles.filterActiveUserIds(body.memberIds ?? []));
  const memberIds = [...new Set(body.memberIds ?? [])].filter(
    (id) => id !== userId && active.has(id),
  );
  const permissions = mergePermissions(body.permissions);
  return deps.txRunner.run(async (tx) => {
    const id = await deps.writes.createGroup(
      {
        type: body.type,
        title: body.title,
        description: body.description ?? null,
        visibility: body.visibility ?? 'closed',
        permissions,
        createdBy: userId,
        memberIds,
      },
      tx,
    );
    await deps.eventBus.emit(
      tx,
      CHAT_EVENTS.CONVERSATION_CREATED,
      {
        conversationId: id,
        type: body.type,
        title: body.title,
        createdBy: userId,
        memberIds: [userId, ...memberIds],
      },
      { actorId: userId, aggregateType: 'conversation', aggregateId: id },
    );
    if (memberIds.length > 0) {
      await deps.eventBus.emit(
        tx,
        CHAT_EVENTS.MEMBER_ADDED,
        { conversationId: id, userIds: memberIds, role: 'member', initial: true },
        { actorId: userId, aggregateType: 'conversation', aggregateId: id },
      );
    }
    return id;
  });
}
