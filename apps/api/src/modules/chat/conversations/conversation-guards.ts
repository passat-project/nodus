import { ErrorCode, type ConversationMemberRole } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { can, parsePermissions, type ConversationAction } from '../permissions.js';
import type { ConversationsRepository } from './conversations.repository.js';

/**
 * Гвард действия матрицы прав беседы (#186, I8): членство и матрица —
 * данные репозитория (не request-scope); не-член и несуществующая беседа
 * неотличимы (404 — не палить наличие), член без права — 403.
 * restrictTypes — типы, где действие вообще имеет смысл (переименование,
 * аватар и мутации состава — только группы/каналы: у direct/task/letter
 * название производное, состав фиксирован сущностью).
 */
export async function requireConversationAction(
  repo: ConversationsRepository,
  conversationId: string,
  userId: string,
  action: ConversationAction,
  restrictTypes?: Array<'group' | 'project_channel'>,
  tx?: TransactionClient,
): Promise<void> {
  const membership = await repo.findMembership(conversationId, userId, tx);
  if (!membership) throw DomainException.notFound('Conversation not found');
  const conv = await repo.findTypeAndPermissions(conversationId, tx);
  if (!conv) throw DomainException.notFound('Conversation not found');
  if (restrictTypes && !restrictTypes.includes(conv.type as 'group' | 'project_channel')) {
    throw new DomainException(
      ErrorCode.VALIDATION_FAILED,
      `Action ${action} is not supported for conversation type ${conv.type}`,
    );
  }
  // Канал, общий чат и чаты папок проекта: состав/роли/название ведёт СУЩНОСТЬ
  // проекта (Р8, #456), ручные мутации запрещены — иначе участник добавит
  // постороннего в секретный проект. Ручные каналы без projectId («Новости компании») — можно.
  if (
    conv.type === 'project_chat' ||
    conv.type === 'project_node' ||
    (conv.type === 'project_channel' && conv.projectId !== null)
  ) {
    throw new DomainException(
      ErrorCode.VALIDATION_FAILED,
      'Project conversation is managed by the project',
    );
  }
  // Системные корпоративные чаты (#1590): состав, название и аватар управляются системой
  // автоматически — ручное добавление/исключение, переименование и смена аватара отключены.
  if (
    conv.systemKey &&
    (action === 'addMembers' || action === 'removeMembers' || action === 'changeInfo')
  ) {
    throw new DomainException(
      ErrorCode.VALIDATION_FAILED,
      'System company conversation membership and settings are managed automatically',
    );
  }
  const allowed = can(
    membership.role as ConversationMemberRole,
    parsePermissions(conv.permissions),
    action,
  );
  if (!allowed) {
    throw DomainException.forbidden(`No permission to ${action}`);
  }
}
