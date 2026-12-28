import {
  Permission,
  type ConversationMember,
  type ListConversationMembersQuery,
  type Paginated,
} from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import { runPaginatedWithLayoutFallback } from '../../../core/search/layout-fallback.helper.js';
import type { LetterChatReader } from '../../correspondence/ports/letter-chat-reader.port.js';
import type { ProjectChatReader } from '../../projects/ports/project-reader.port.js';
import type { TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import { buildMembersPageResult, decodeMemberCursor } from './conversation-members-leave.helper.js';
import { mapConversationMembers } from './conversation-members.mapper.js';
import { resolveConversationReadAccess } from './conversation-read-access.helper.js';
import type { ConversationsRepository } from './conversations.repository.js';

/** Зависимости чтения и поиска списка участников беседы (#186, #1686, #1916). */
export interface ListConversationMembersDeps {
  repo: ConversationsRepository;
  userProfiles: UserProfileReader;
  projectChat?: ProjectChatReader;
  taskChat?: TaskChatReader;
  letterChat?: LetterChatReader;
  assertAiVisible: (conversationId: string) => Promise<void>;
}

/**
 * Возвращает пагинированный список участников беседы с учётом доступа на чтение
 * (участник, решающий задачи #433 или читатель «Ленты» проекта #456, #1916),
 * скрытия уволенных по умолчанию (#1686) и фоллбэка раскладки клавиатуры.
 */
export async function listConversationMembers(
  deps: ListConversationMembersDeps,
  actorOrUserId: string | { id: string; permissions: readonly string[] },
  conversationId: string,
  query: Omit<ListConversationMembersQuery, 'deactivatedOnly'> & { deactivatedOnly?: boolean },
  maxMembers: number,
): Promise<Paginated<ConversationMember>> {
  const viewerPermissions = typeof actorOrUserId === 'string' ? [] : actorOrUserId.permissions;
  const { membership } = await resolveConversationReadAccess(
    {
      conversations: deps.repo,
      projectChat: deps.projectChat,
      taskChat: deps.taskChat,
      letterChat: deps.letterChat,
    },
    actorOrUserId,
    conversationId,
  );
  await deps.assertAiVisible(conversationId);
  const deactivatedOnly = Boolean(query.deactivatedOnly);
  const canSeeDeactivated =
    membership?.role === 'owner' ||
    membership?.role === 'admin' ||
    viewerPermissions.includes(Permission.CORE_ADMIN);
  if (deactivatedOnly && !canSeeDeactivated) {
    throw DomainException.forbidden(
      'Only chat owners, moderators, or admins can view deactivated members',
    );
  }
  const allDeactivatedIds = deps.userProfiles.listDeactivatedIds
    ? await deps.userProfiles.listDeactivatedIds()
    : [];
  const cursor = decodeMemberCursor(query.cursor);
  const fetchMembersPage = async (
    effectiveSearch: string,
    pageOpts: { limit: number; cursor?: ReturnType<typeof decodeMemberCursor> },
  ) => {
    const searchUserIds = effectiveSearch
      ? (
          await (deactivatedOnly
            ? (deps.userProfiles.searchAllByDisplayName?.(effectiveSearch, maxMembers) ??
              deps.userProfiles.searchByDisplayName(effectiveSearch, maxMembers))
            : deps.userProfiles.searchByDisplayName(effectiveSearch, maxMembers))
        ).map((ref) => ref.id)
      : undefined;
    return deps.repo.listMembersPage(conversationId, {
      ...pageOpts,
      searchUserIds,
      ...(deactivatedOnly
        ? { includeUserIds: allDeactivatedIds }
        : { excludeUserIds: allDeactivatedIds }),
    });
  };
  const { result: rows } = await runPaginatedWithLayoutFallback(
    query.search,
    Boolean(query.cursor),
    (s) => fetchMembersPage(s, { limit: query.limit, cursor }),
    (r) => r.length === 0,
    (s) => fetchMembersPage(s, { limit: 1, cursor: undefined }).then((r) => r.length > 0),
  );
  const page = rows.length > query.limit ? rows.slice(0, query.limit) : rows;
  return buildMembersPageResult(
    rows,
    query.limit,
    await mapConversationMembers(page, deps.userProfiles),
  );
}
