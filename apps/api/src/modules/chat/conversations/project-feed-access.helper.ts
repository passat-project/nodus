import { ErrorCode, type FollowConversationResult } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import type { LetterChatReader } from '../../correspondence/ports/letter-chat-reader.port.js';
import type { ProjectChatReader } from '../../projects/ports/project-reader.port.js';
import type { TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import type { LetterChatService } from '../letter-chat/letter-chat.service.js';
import { assertProjectConversationAccess } from '../messages/project-conversation-access.helper.js';
import { canViewTaskConversation } from '../messages/task-conversation-access.helper.js';
import type { TaskChatService } from '../task-chat/task-chat.service.js';
import type { ConversationMembersRepository } from './conversation-members.repository.js';
import type { ConversationListRow } from './conversations-list.select.js';
import type { ConversationsRepository } from './conversations.repository.js';
import { isActiveProjectRosterMember } from './roster-active.helper.js';

/** Актор-пользователь для проверки read-only доступа к ветке из «Ленты» проекта. */
export interface ProjectFeedViewerActor {
  id: string;
  permissions: readonly string[];
}

/** Результат проверки read-only доступа из общей «Ленты» проекта (#456). */
export interface ProjectFeedAccessResult {
  allowed: boolean;
  canJoin: boolean;
  projectId?: string;
  entityType?: 'task' | 'letter';
  entityId?: string;
}

/** Зависимости проверки доступа к ветке из «Ленты» проекта. */
export interface ProjectFeedAccessDeps {
  conversations: Pick<ConversationsRepository, 'findTypeAndPermissions'>;
  projects?: Pick<ProjectChatReader, 'canView' | 'roster'>;
  taskChat?: Pick<
    TaskChatReader,
    | 'confidentialTaskIds'
    | 'canView'
    | 'projectIdAndClosed'
    | 'isPublicToProject'
    | 'canJoinQuietly'
  >;
  letterChat?: Pick<
    LetterChatReader,
    | 'textDeniedLetterIds'
    | 'canView'
    | 'projectIdAndClosed'
    | 'letterFeedMeta'
    | 'isPublicToProject'
  >;
}

/**
 * Проверяет право участника проекта читать чужую неконфиденциальную беседу
 * задачи или письма из общей «Ленты» проекта (`readOnly`, #456, Р6):
 * 1. Беседа типа `task` или `letter` привязана к проекту `projectId`.
 * 2. Актор состоит в `roster` этого проекта и видит проект (`canView`).
 * 3. Сущность НЕ конфиденциальна (строгий запрет даже при `view_confidential` / `task.view_all`).
 * 4. Сущность видима актору (`canView`).
 */
export async function checkProjectFeedAccess(
  deps: ProjectFeedAccessDeps,
  conversationId: string,
  actor: ProjectFeedViewerActor,
): Promise<ProjectFeedAccessResult> {
  if (!deps.projects) return { allowed: false, canJoin: false };
  const conv = await deps.conversations.findTypeAndPermissions(conversationId);
  if (!conv || !conv.projectId || (conv.type !== 'task' && conv.type !== 'letter')) {
    return { allowed: false, canJoin: false };
  }
  if (!(await deps.projects.canView(conv.projectId, actor))) {
    return { allowed: false, canJoin: false };
  }
  const roster = await deps.projects.roster(conv.projectId);
  if (!isActiveProjectRosterMember(roster, actor.id)) {
    return { allowed: false, canJoin: false };
  }

  if (conv.type === 'task' && conv.taskId) {
    if (!deps.taskChat?.confidentialTaskIds) return { allowed: false, canJoin: false };
    const denied = await deps.taskChat.confidentialTaskIds([conv.taskId]);
    if (denied.has(conv.taskId)) return { allowed: false, canJoin: false };
    // Изоляция задач ограниченных типов (`restricted`, #1711): не-участникам через «Ленту» закрыто.
    if (!deps.taskChat.isPublicToProject || !(await deps.taskChat.isPublicToProject(conv.taskId))) {
      return { allowed: false, canJoin: false };
    }
    if (!(await deps.taskChat.canView(conv.taskId, actor))) {
      return { allowed: false, canJoin: false };
    }
    const entity = await deps.taskChat.projectIdAndClosed?.(conv.taskId);
    if (!entity || entity.projectId !== conv.projectId) return { allowed: false, canJoin: false };
    const canJoin = !entity.closed
      ? typeof deps.taskChat.canJoinQuietly === 'function'
        ? await deps.taskChat.canJoinQuietly(conv.taskId, actor, conv.projectId)
        : true
      : false;
    return {
      allowed: true,
      canJoin,
      projectId: conv.projectId,
      entityType: 'task',
      entityId: conv.taskId,
    };
  }

  if (conv.type === 'letter' && conv.letterId) {
    if (!deps.letterChat) return { allowed: false, canJoin: false };
    const denied = await deps.letterChat.textDeniedLetterIds([conv.letterId]);
    if (denied.has(conv.letterId)) return { allowed: false, canJoin: false };
    if (!(await deps.letterChat.canView(conv.letterId, actor))) {
      return { allowed: false, canJoin: false };
    }
    const entity = await deps.letterChat.projectIdAndClosed?.(conv.letterId);
    if (!entity || entity.projectId !== conv.projectId) return { allowed: false, canJoin: false };
    const [meta] = (await deps.letterChat.letterFeedMeta?.([conv.letterId])) ?? [];
    // Незарегистрированные письма не открываются не-участникам через «Ленту» (#1711).
    if (!meta || !meta.registered) return { allowed: false, canJoin: false };
    if (
      deps.letterChat.isPublicToProject &&
      !(await deps.letterChat.isPublicToProject(conv.letterId))
    ) {
      return { allowed: false, canJoin: false };
    }
    return {
      allowed: true,
      canJoin: Boolean(!entity.closed && !meta.closed && meta.registered),
      projectId: conv.projectId,
      entityType: 'letter',
      entityId: conv.letterId,
    };
  }

  return { allowed: false, canJoin: false };
}

/** Переключение подписки «Следить» на чат папки `project_node` (вынесено из `ConversationsService`, I5). */
export async function executeFollowToggle(
  deps: {
    conversations: Pick<ConversationsRepository, 'findMembership' | 'findTypeAndPermissions'>;
    memberships: Pick<ConversationMembersRepository, 'setFollowing'>;
  },
  userId: string,
  conversationId: string,
  following: boolean,
  tx?: import('../../../core/database/transaction-runner.js').TransactionClient,
): Promise<FollowConversationResult> {
  if (!(await deps.conversations.findMembership(conversationId, userId, tx))) {
    throw DomainException.notFound('Conversation not found');
  }
  const conv = await deps.conversations.findTypeAndPermissions(conversationId, tx);
  if (!conv) throw DomainException.notFound('Conversation not found');
  if (conv.type !== 'project_node') {
    throw new DomainException(
      ErrorCode.VALIDATION_FAILED,
      'Following toggle is supported only for project folder chats',
    );
  }
  await deps.memberships.setFollowing(conversationId, userId, following, tx);
  return { following };
}

/**
 * Проверяет тихий read-only доступ к обсуждению задачи для любого пользователя,
 * видящего задачу через `visibleTasksWhere` (#1961): админ, руководитель отдела,
 * коллега по праву `task.view_department`, зритель открытого проекта.
 * `canJoin` открывает авто-подключение наблюдателем при отправке сообщения для
 * незакрытых неконфиденциальных задач (вне чужих секретных проектов — W3-06).
 */
async function checkTaskQuietReadAccess(
  deps: ProjectFeedAccessDeps,
  taskId: string,
  actor: ProjectFeedViewerActor,
): Promise<ProjectFeedAccessResult> {
  // Fail-closed (#1961): без `confidentialTaskIds` или при попадании в конфиденциальные/
  // удалённые/секретные проекты тихий доступ не-участнику закрыт — строго согласовано с
  // `resolveConversationReadAccess` и `TaskChatService.openForUser` (200 vs 404).
  if (!deps.taskChat?.canView || typeof deps.taskChat.confidentialTaskIds !== 'function') {
    return { allowed: false, canJoin: false };
  }
  const denied = await deps.taskChat.confidentialTaskIds([taskId]);
  if (denied.has(taskId)) {
    return { allowed: false, canJoin: false };
  }
  if (!(await deps.taskChat.canView(taskId, actor))) {
    return { allowed: false, canJoin: false };
  }
  const entity = await deps.taskChat.projectIdAndClosed?.(taskId);
  const canJoin =
    typeof deps.taskChat.canJoinQuietly === 'function'
      ? await deps.taskChat.canJoinQuietly(taskId, actor)
      : Boolean(entity && !entity.closed);
  return {
    allowed: true,
    canJoin,
    ...(entity?.projectId ? { projectId: entity.projectId } : {}),
    entityType: 'task',
    entityId: taskId,
  };
}

/** Присоединение к открытой задаче/письму из «Ленты» или тихого чата задачи (`POST /join`, #456, #1961). */
export async function executeJoinFromFeed(
  deps: ProjectFeedAccessDeps & {
    taskChat?: TaskChatReader;
    letterChat?: LetterChatReader;
    taskChatService?: TaskChatService;
    letterChatService?: LetterChatService;
  },
  actor: ProjectFeedViewerActor,
  conversationId: string,
): Promise<void> {
  let access = await checkProjectFeedAccess(deps, conversationId, actor);
  let fromProjectFeed = access.allowed;
  if (!access.allowed) {
    const conv = await deps.conversations.findTypeAndPermissions(conversationId);
    if (conv?.type === 'task' && conv.taskId) {
      access = await checkTaskQuietReadAccess(deps, conv.taskId, actor);
      fromProjectFeed = false;
    }
  }
  if (!access.allowed) throw DomainException.notFound('Conversation not found');
  if (!access.canJoin) throw DomainException.forbidden('Cannot join this conversation');
  if (access.entityType === 'task' && access.entityId) {
    const outcome = await deps.taskChat?.joinAsObserver?.(
      access.entityId,
      actor,
      fromProjectFeed ? access.projectId : undefined,
    );
    if (!outcome || outcome === 'forbidden') {
      throw DomainException.forbidden('Cannot join this task conversation');
    }
    await deps.taskChatService?.sync(access.entityId, actor.id, { unmuteUserId: actor.id });
    return;
  }
  if (access.entityType === 'letter' && access.entityId) {
    const outcome = await deps.letterChat?.joinAsObserver?.(
      access.entityId,
      actor,
      access.projectId,
    );
    if (!outcome || outcome === 'forbidden') {
      throw DomainException.forbidden('Cannot join this letter conversation');
    }
    await deps.letterChatService?.sync(access.entityId, actor.id, { unmuteUserId: actor.id });
    return;
  }
  throw DomainException.notFound('Conversation not found');
}

/**
 * Читает строку беседы для участника, решающего задачи (#433) или участника
 * проекта из общей «Ленты» (#456); остальным — 404 без оракула.
 */
export async function loadReadableConversationRow(
  deps: ProjectFeedAccessDeps & {
    conversations: Pick<
      ConversationsRepository,
      'findListItem' | 'findListItemAsReader' | 'findTaskId' | 'findTypeAndPermissions'
    >;
    taskChat: Pick<
      TaskChatReader,
      'isDecider' | 'confidentialTaskIds' | 'canView' | 'projectIdAndClosed'
    >;
  },
  conversationId: string,
  actorOrUserId: string | ProjectFeedViewerActor,
): Promise<{ row: ConversationListRow; viewerId: string }> {
  const actor =
    typeof actorOrUserId === 'string'
      ? { id: actorOrUserId, permissions: [] as readonly string[] }
      : actorOrUserId;
  const viewerId = actor.id;
  let row = await deps.conversations.findListItem(conversationId, viewerId);
  if (row) {
    // Синхронная проверка видимости задачи для бесед `type === 'task'` (#1714).
    if (
      row.type === 'task' &&
      !(await canViewTaskConversation(
        row.task_id ? { findTaskId: async () => row!.task_id } : deps.conversations,
        deps.taskChat,
        conversationId,
        actor,
      ))
    ) {
      throw DomainException.notFound('Conversation not found');
    }
    // Синхронная проверка видимости проекта для проектных бесед (`project_chat`/`project_channel`/`project_node`, #2038).
    await assertProjectConversationAccess(
      deps.conversations,
      deps.projects,
      conversationId,
      actor,
      {
        type: row.type,
        projectId: row.project_id,
      },
    );
  } else {
    const taskId = await deps.conversations.findTaskId(conversationId);
    const feedAccess = await checkProjectFeedAccess(deps, conversationId, actor);
    if (feedAccess.allowed) {
      const readerRow = await deps.conversations.findListItemAsReader(conversationId, viewerId);
      row = readerRow ? { ...readerRow, canJoin: feedAccess.canJoin } : null;
    } else if (taskId !== null) {
      const quietAccess = await checkTaskQuietReadAccess(deps, taskId, actor);
      if (quietAccess.allowed) {
        const readerRow = await deps.conversations.findListItemAsReader(conversationId, viewerId);
        row = readerRow ? { ...readerRow, canJoin: quietAccess.canJoin } : null;
      } else if (await deps.taskChat.isDecider(taskId, viewerId)) {
        row = await deps.conversations.findListItemAsReader(conversationId, viewerId);
      }
    }
  }
  if (!row) throw DomainException.notFound('Conversation not found');
  return { row, viewerId };
}

/**
 * Определяет, можно ли рассылать `chat.project_activity` на весь `roster` проекта
 * или только участникам беседы (#456): незарегистрированные письма и задачи
 * ограниченных типов (`restricted`) не должны раскрывать факт активности посторонним.
 */
export async function canBroadcastProjectActivity(
  conversations: Partial<Pick<ConversationsRepository, 'findLetterId' | 'findTaskId'>>,
  letterChat: Pick<LetterChatReader, 'isPublicToProject'> | undefined,
  taskChat: Pick<TaskChatReader, 'isPublicToProject'> | undefined,
  conversationId: string,
  confidential: boolean,
): Promise<boolean> {
  if (confidential) return false;
  if (typeof conversations.findLetterId === 'function') {
    const letterId = await conversations.findLetterId(conversationId);
    if (letterId) {
      return Boolean(
        letterChat?.isPublicToProject && (await letterChat.isPublicToProject(letterId)),
      );
    }
  }
  if (typeof conversations.findTaskId === 'function') {
    const taskId = await conversations.findTaskId(conversationId);
    if (taskId) {
      return Boolean(taskChat?.isPublicToProject && (await taskChat.isPublicToProject(taskId)));
    }
  }
  return true;
}
