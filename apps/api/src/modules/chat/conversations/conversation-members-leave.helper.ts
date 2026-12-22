import { CHAT_EVENTS, ErrorCode, type ConversationMember, type Paginated } from '@nodus/contracts';
import { z } from 'zod';
import type { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import { decodeCursor, encodeCursor } from '../../../core/pagination/cursor.util.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { ConversationMembersRepository } from './conversation-members.repository.js';
import type { ConversationsRepository } from './conversations.repository.js';
import type { ConversationsWriteRepository } from './conversations-write.repository.js';

/** Курсор страницы участников: keyset `(rank, joined_at, user_id)`. */
const memberCursorSchema = z.object({
  rank: z.number().int().min(0).max(2),
  joinedAt: z.iso.datetime(),
  userId: z.string().uuid(),
});

/** Сортировочные ранги ролей для списка (владелец первым). */
const SORT_RANK: Record<string, number> = { owner: 0, admin: 1, member: 2 };

/**
 * Декодирует курсор списка участников и формирует `nextCursor` для страницы.
 */
export function decodeMemberCursor(cursor?: string) {
  return cursor ? decodeCursor(cursor, memberCursorSchema) : undefined;
}

/** Собирает пагинированный ответ списка участников из строк страницы. */
export function buildMembersPageResult(
  rows: Array<{ userId: string; role: string; joinedAt: Date; joinedAtCursor?: string }>,
  limit: number,
  items: ConversationMember[],
): Paginated<ConversationMember> {
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const last = page.at(-1);
  return {
    items,
    nextCursor:
      hasMore && last
        ? encodeCursor({
            rank: SORT_RANK[last.role] ?? 2,
            joinedAt: last.joinedAtCursor ?? last.joinedAt.toISOString(),
            userId: last.userId,
          })
        : null,
  };
}

/** Зависимости операции самостоятельного выхода из беседы. */
export interface LeaveConversationDeps {
  repo: ConversationsRepository;
  writes: ConversationsWriteRepository;
  memberships: ConversationMembersRepository;
  txRunner: TransactionRunner;
  eventBus: EventBus;
  userProfiles: UserProfileReader;
}

/**
 * Самостоятельный выход участника из беседы (#1687): разрешён любому участнику
 * (включая `admin` и `owner`) в обычной группе (`group` без `systemKey`) или
 * ручном канале (`project_channel` без `projectId` и `systemKey`).
 * При выходе `owner` передаёт роль старшему оставшемуся активному участнику.
 */
export async function leaveConversation(
  deps: LeaveConversationDeps,
  userId: string,
  conversationId: string,
): Promise<void> {
  await deps.txRunner.run(async (tx) => {
    await deps.writes.lockConversation(conversationId, tx);

    const actor = await deps.repo.findMembership(conversationId, userId, tx);
    if (!actor) throw DomainException.notFound('Conversation not found');

    const conv = await deps.repo.findTypeAndPermissions(conversationId, tx);
    if (!conv) throw DomainException.notFound('Conversation not found');

    const isStandaloneChannel = conv.type === 'project_channel' && conv.projectId === null;
    if (conv.type !== 'group' && !isStandaloneChannel) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        `Cannot leave conversation of type ${conv.type}`,
      );
    }
    if (conv.systemKey) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Cannot leave system company conversation',
      );
    }

    if (actor.role === 'owner') {
      const candidates = await deps.memberships.listNextOwnerCandidates(conversationId, userId, tx);
      if (candidates.length > 0) {
        const activeSet = new Set(await deps.userProfiles.filterActiveUserIds(candidates, tx));
        const nextOwnerId = candidates.find((id) => activeSet.has(id));
        if (nextOwnerId) {
          const promoted = await deps.memberships.updateMemberRole(
            conversationId,
            nextOwnerId,
            'owner',
            tx,
          );
          if (promoted) {
            await deps.eventBus.emit(
              tx,
              CHAT_EVENTS.MEMBER_ROLE_CHANGED,
              { conversationId, userId: nextOwnerId, role: 'owner', actorId: userId },
              { actorId: userId, aggregateType: 'conversation', aggregateId: conversationId },
            );
          }
        }
      }
    }

    if (!(await deps.memberships.removeMember(conversationId, userId, tx))) {
      throw DomainException.notFound('Conversation not found');
    }

    await deps.eventBus.emit(
      tx,
      CHAT_EVENTS.MEMBER_REMOVED,
      { conversationId, userId, actorId: userId, left: true },
      { actorId: userId, aggregateType: 'conversation', aggregateId: conversationId },
    );
  });
}
