import { DomainException } from '../../../core/errors/domain-exception.js';
import type { LetterChatReader } from '../../correspondence/ports/letter-chat-reader.port.js';
import type { ProjectChatReader } from '../../projects/ports/project-reader.port.js';
import type { TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import { assertProjectConversationAccess } from '../messages/project-conversation-access.helper.js';
import {
  assertTaskConversationAccess,
  normalizeTaskChatActor,
  type TaskChatActor,
} from '../messages/task-conversation-access.helper.js';
import type { ConversationsRepository } from './conversations.repository.js';
import { checkProjectFeedAccess } from './project-feed-access.helper.js';

/** Запись членства пользователя в беседе, возвращаемая `ConversationsRepository.findMembership`. */
export type ConversationMembership = NonNullable<
  Awaited<ReturnType<ConversationsRepository['findMembership']>>
>;

/** Зависимости единой проверки read-доступа к беседе (участник / решающий / «Лента» проекта). */
export interface ConversationReadAccessDeps {
  conversations: Pick<ConversationsRepository, 'findMembership'> &
    Partial<Pick<ConversationsRepository, 'findTaskId' | 'findTypeAndPermissions'>>;
  projectChat?: ProjectChatReader;
  taskChat?: TaskChatReader;
  letterChat?: LetterChatReader;
}

/** Результат проверки read-доступа к беседе: прямое членство либо read-only доступ. */
export type ConversationReadAccessResult =
  { isMember: true; membership: ConversationMembership } | { isMember: false; membership: null };

/**
 * Единый контур проверки права чтения беседы (#1916, выравнивание с `GET /messages` и `vault`):
 * 1. Участник беседы (`findMembership`) — синхронная проверка видимости задачи (`assertTaskConversationAccess`).
 * 2. Решающий текущего шага задачи (`taskChat.isDecider`, #433) — read-only доступ.
 * 3. Участник открытого проекта для публичной неконфиденциальной задачи/письма (`checkProjectFeedAccess`, #456).
 * 4. Иначе — 404 без раскрытия существования беседы.
 *
 * ВАЖНО: вызывать строго ДО `txRunner.run(...)` — порты `taskChat`/`projectChat`/`letterChat`
 * читают через основной пул Prisma вне переданного `tx`.
 */
export async function resolveConversationReadAccess(
  deps: ConversationReadAccessDeps,
  actorOrUserId: string | TaskChatActor,
  conversationId: string,
): Promise<ConversationReadAccessResult> {
  const actor = normalizeTaskChatActor(actorOrUserId);
  const membership = await deps.conversations.findMembership(conversationId, actor.id);
  if (membership) {
    await assertTaskConversationAccess(deps.conversations, deps.taskChat, conversationId, actor);
    await assertProjectConversationAccess(
      deps.conversations,
      deps.projectChat,
      conversationId,
      actor,
    );
    return { isMember: true, membership };
  }

  const taskId =
    typeof deps.conversations.findTaskId === 'function'
      ? await deps.conversations.findTaskId(conversationId)
      : null;
  if (taskId != null && deps.taskChat) {
    // Тихий просмотр чата задачи (#1961): проверяем ДО `isDecider`, чтобы в 99%
    // случаев (админ, отдел, открытый проект) не делать двойного `ViewerResolver.resolve`.
    // Fail-closed: без `confidentialTaskIds` тихую ветку не открываем.
    if (
      typeof deps.taskChat.confidentialTaskIds === 'function' &&
      typeof deps.taskChat.canView === 'function'
    ) {
      const confidentialSet = await deps.taskChat.confidentialTaskIds([taskId]);
      if (confidentialSet && !confidentialSet.has(taskId)) {
        if (await deps.taskChat.canView(taskId, actor)) {
          return { isMember: false, membership: null };
        }
      }
    }
    if (await deps.taskChat.isDecider(taskId, actor.id)) {
      return { isMember: false, membership: null };
    }
  }

  if (typeof deps.conversations.findTypeAndPermissions === 'function') {
    const feedAccess = await checkProjectFeedAccess(
      {
        conversations: {
          findTypeAndPermissions: deps.conversations.findTypeAndPermissions.bind(
            deps.conversations,
          ),
        },
        projects: deps.projectChat,
        taskChat: deps.taskChat,
        letterChat: deps.letterChat,
      },
      conversationId,
      actor,
    );
    if (feedAccess.allowed) {
      return { isMember: false, membership: null };
    }
  }

  throw DomainException.notFound('Conversation not found');
}
