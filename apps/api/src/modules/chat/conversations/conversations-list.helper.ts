import { z } from 'zod';
import {
  CHAT_EVENTS,
  ui,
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
import { AiPrivacyContext } from '../../../core/privacy/ai-privacy-context.js';
import { runPaginatedWithLayoutFallback } from '../../../core/search/layout-fallback.helper.js';
import type { LetterChatReader } from '../../correspondence/ports/letter-chat-reader.port.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import type { TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import { mergePermissions } from '../permissions.js';
import type { ConversationItemMapper } from './conversation-item.mapper.js';
import type { ConversationListCursor, ConversationListRow } from './conversations-list.select.js';
import type { ConversationsWriteRepository } from './conversations-write.repository.js';
import type { ConversationsRepository } from './conversations.repository.js';

/** Потолок сущностных совпадений в поиске бесед (#956). */
const SEARCH_ENTITY_LIMIT = 200;

/**
 * Совпадает ли запрос с отображаемым названием «Избранное» (#1800):
 * у беседы с собой `title` в БД NULL, название живёт только в i18n —
 * берём ту же строку `ui.chat.notes`, что показывает интерфейс.
 */
export function matchesNotesLabel(query: string): boolean {
  return ui.chat.notes.toLowerCase().includes(query.trim().toLowerCase());
}

/** Максимум курсорных страниц при постраничной фильтрации конфиденциальных бесед в облачном ИИ. */
const MAX_PRIVACY_PAGES = 10;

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
  projectReader?: ProjectReader;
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
  const cursor = query.cursor ? decodeCursor(query.cursor, conversationCursorSchema) : undefined;
  // Загружает строки бесед для заданной поисковой фразы и параметров окна (#1807).
  const fetchRows = (
    effectiveSearch: string,
    pageOpts: { limit: number; cursor?: ConversationListCursor },
  ) => fetchConversationRows(deps, userId, query, effectiveSearch, pageOpts);

  const { result: rows } = await runPaginatedWithLayoutFallback(
    query.search,
    Boolean(query.cursor),
    (effectiveSearch) =>
      fetchRows(effectiveSearch, {
        limit: query.limit,
        cursor: cursor as ConversationListCursor | undefined,
      }),
    (r) => r.length === 0,
    (originalSearch) =>
      fetchRows(originalSearch, { limit: 1, cursor: undefined }).then((r) => r.length > 0),
  );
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

/** Выполняет port-поиски и выборку видимых строк бесед для конкретной поисковой строки. */
async function fetchConversationRows(
  deps: ListConversationsDeps,
  userId: string,
  query: Partial<Pick<ListConversationsQuery, 'scope' | 'includeClosed' | 'unreadOnly'>>,
  effectiveSearch: string,
  pageOpts: { limit: number; cursor?: ConversationListCursor },
): Promise<ConversationListRow[]> {
  let searchTitle: string | undefined;
  let searchUserIds: string[] | undefined;
  let searchDirectUserIds: string[] | undefined;
  let searchTaskIds: string[] | undefined;
  let searchLetterIds: string[] | undefined;
  let searchNotes: boolean | undefined;
  let deactivatedUserIds: string[] | undefined;
  if (effectiveSearch) {
    searchTitle = escapeLikePattern(effectiveSearch);
    searchNotes = matchesNotesLabel(effectiveSearch);
    const [activeUsers, allUsers, taskIds, letterIds] = await Promise.all([
      deps.userProfiles.searchByDisplayName(effectiveSearch, 100),
      deps.userProfiles.searchAllByDisplayName
        ? deps.userProfiles.searchAllByDisplayName(effectiveSearch, 100)
        : Promise.resolve(null),
      deps.taskChat.searchIds(effectiveSearch, SEARCH_ENTITY_LIMIT),
      deps.letterChat.searchIds(effectiveSearch, SEARCH_ENTITY_LIMIT),
    ]);
    searchUserIds = activeUsers.map((ref) => ref.id);
    // Поиск существующих `direct`-чатов включает уволенных; группы ищутся только по активным (#1686).
    searchDirectUserIds = allUsers ? allUsers.map((ref) => ref.id) : searchUserIds;
    searchTaskIds = taskIds;
    searchLetterIds = letterIds;
  } else if (deps.userProfiles.listDeactivatedIds) {
    deactivatedUserIds = await deps.userProfiles.listDeactivatedIds();
  }
  return fetchVisibleConversations(deps, userId, {
    limit: pageOpts.limit,
    cursor: pageOpts.cursor,
    searchTitle,
    searchUserIds,
    searchDirectUserIds,
    deactivatedUserIds,
    searchTaskIds,
    searchLetterIds,
    searchNotes,
    scope: query.scope,
    includeClosed: query.includeClosed,
    unreadOnly: query.unreadOnly,
    hasSearch: Boolean(effectiveSearch),
  });
}

/**
 * Постраничная выборка бесед с ограничением объёма проверок приватности (≤ `limit + 1`
 * на итерацию): в облачном контуре ИИ исключает секретные проекты на уровне SQL и
 * проверяет конфиденциальные задачи/письма только для текущей страницы без полного сканирования.
 */
async function fetchVisibleConversations(
  deps: ListConversationsDeps,
  userId: string,
  opts: {
    limit: number;
    cursor?: ConversationListCursor;
    searchTitle?: string;
    searchUserIds?: string[];
    searchDirectUserIds?: string[];
    deactivatedUserIds?: string[];
    searchTaskIds?: string[];
    searchLetterIds?: string[];
    /** Запрос совпал с отображаемым названием «Избранное» (#1800). */
    searchNotes?: boolean;
    scope?: 'all' | 'chats' | 'tasks' | 'letters' | 'direct';
    includeClosed?: boolean;
    unreadOnly?: boolean;
    hasSearch: boolean;
  },
): Promise<ConversationListRow[]> {
  if (!AiPrivacyContext.shouldExcludeConfidential()) {
    return deps.repo.listForUser(userId, opts);
  }
  const secretProjectIds = deps.projectReader?.allSecretProjectIds
    ? await deps.projectReader.allSecretProjectIds()
    : null;
  const excludeConfidential = {
    projectIds: secretProjectIds ?? [],
    ...(secretProjectIds === null ? { excludeAllProjectConversations: true } : {}),
  };
  // Вкладки `chats` и `direct` не содержат чатов задач и писем — достаточно одного SQL-запроса.
  if (opts.scope === 'chats' || opts.scope === 'direct') {
    return deps.repo.listForUser(userId, { ...opts, excludeConfidential });
  }
  const collected: ConversationListRow[] = [];
  let pageCursor = opts.cursor;
  for (let pageIndex = 0; pageIndex < MAX_PRIVACY_PAGES; pageIndex += 1) {
    const batch = await deps.repo.listForUser(userId, {
      ...opts,
      cursor: pageCursor,
      excludeConfidential,
    });
    if (batch.length === 0) break;
    const taskIds = [...new Set(batch.map((r) => r.task_id).filter((id): id is string => !!id))];
    const letterIds = [
      ...new Set(batch.map((r) => r.letter_id).filter((id): id is string => !!id)),
    ];
    const [deniedTaskIds, deniedLetterIds] = await Promise.all([
      taskIds.length > 0
        ? deps.taskChat.confidentialTaskIds
          ? deps.taskChat.confidentialTaskIds(taskIds)
          : Promise.resolve(new Set<string>(taskIds))
        : Promise.resolve(new Set<string>()),
      letterIds.length > 0
        ? deps.letterChat.textDeniedLetterIds(letterIds)
        : Promise.resolve(new Set<string>()),
    ]);
    for (const row of batch) {
      if (row.task_id && deniedTaskIds.has(row.task_id)) continue;
      if (row.letter_id && deniedLetterIds.has(row.letter_id)) continue;
      collected.push(row);
      if (collected.length > opts.limit) return collected;
    }
    if (batch.length <= opts.limit) break;
    const rawLast = batch.at(-1)!;
    pageCursor = {
      at: rawLast.last_activity_at?.toISOString() ?? null,
      id: rawLast.id,
      ...(opts.hasSearch && rawLast.search_match
        ? { rank: rawLast.search_match === 'member' ? 1 : 0 }
        : {}),
    };
  }
  return collected;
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
