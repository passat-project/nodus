import { ErrorCode } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { ProjectChatReader } from '../../projects/ports/project-reader.port.js';
import type { MemberRow } from '../conversations/conversations.repository.js';
import { can, parsePermissions } from '../permissions.js';
import type { MessageRow } from './message-row.js';
import type { MessagesRepository } from './messages.repository.js';

/**
 * Проверяет право актора отправлять корневое сообщение в беседу (#52 Р8, I8):
 * в треды могут писать все участники беседы, а корневые посты в канале проекта
 * проверяются через порт `PROJECT_CHAT_READER`.
 */
export async function assertCanPostRoot(
  projectChat: Pick<ProjectChatReader, 'canPost'>,
  actor: { id: string; permissions: readonly string[] },
  membership: Pick<MemberRow, 'role'>,
  conversation: { type: string; projectId: string | null; permissions: unknown },
): Promise<void> {
  const permissions = parsePermissions(conversation.permissions);
  const allowed =
    conversation.type === 'project_channel' && conversation.projectId
      ? await projectChat.canPost(conversation.projectId, actor)
      : can(membership.role as 'owner' | 'admin' | 'member', permissions, 'post');
  if (!allowed) {
    throw DomainException.forbidden('Posting in this conversation requires permission');
  }
}

/**
 * Загружает и валидирует корневое сообщение треда при отправке ответа (#42):
 * тред всегда одноуровневый, корень обязан принадлежать этой же беседе.
 */
export async function loadValidatedThreadRoot(
  repo: Pick<MessagesRepository, 'findByIdInConversation'>,
  conversationId: string,
  threadRootId: string | null,
  tx: TransactionClient,
): Promise<MessageRow | null> {
  if (threadRootId === null) return null;
  const threadRoot = await repo.findByIdInConversation(conversationId, threadRootId, tx);
  if (!threadRoot || threadRoot.threadRootId !== null) {
    throw DomainException.notFound('Thread root not found');
  }
  return threadRoot;
}

/** Проверяет, что Idempotency-Key не был ранее применён к другой беседе. */
export function assertReplaySameConversation(
  existingConversationId: string,
  targetConversationId: string,
): void {
  if (existingConversationId !== targetConversationId) {
    throw new DomainException(
      ErrorCode.CONFLICT,
      'Idempotency-Key already used for another message',
    );
  }
}
