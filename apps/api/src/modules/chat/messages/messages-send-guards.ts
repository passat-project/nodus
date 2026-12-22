import { ErrorCode, type EditMessageBody } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { ProjectChatReader } from '../../projects/ports/project-reader.port.js';
import type { MemberRow } from '../conversations/conversations.repository.js';
import { can, parsePermissions } from '../permissions.js';
import type { ThreadParticipantsRepository } from './thread-participants.repository.js';
import type { BacklinksWriteRepository } from '../backlinks/backlinks-write.repository.js';
import type { VaultAttachmentDelta } from '../vault/vault-kinds.js';
import type { VaultWriteRepository } from '../vault/vault-write.repository.js';
import { emitMessageEditedEvent } from './messages-edit-attachments.js';
import { addMentionWatchers } from './mentions.js';
import type { MessageRow } from './message-row.js';
import type { MessagesLifecycleRepository } from './messages-lifecycle.repository.js';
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
  tx?: TransactionClient,
): Promise<void> {
  const permissions = parsePermissions(conversation.permissions);
  const allowed =
    conversation.type === 'project_channel' && conversation.projectId
      ? await projectChat.canPost(conversation.projectId, actor, tx)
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
  if (threadRoot.kind === 'system') {
    throw DomainException.forbidden('Cannot start a thread on system messages');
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

/** Применяет текстовую правку сообщения: витрина, обновление строки, наблюдатели треда и событие (#188, #720). */
export async function applyMessageEditMutation(
  deps: {
    vault: Pick<VaultWriteRepository, 'applyMessageEdited'>;
    backlinks?: Pick<BacklinksWriteRepository, 'applyEdited'>;
    lifecycle: Pick<MessagesLifecycleRepository, 'updateEditText'>;
    messages?: Pick<MessagesRepository, 'findMaxThreadSeq'>;
    threadParticipants: ThreadParticipantsRepository;
    eventBus: Pick<EventBus, 'emit'>;
  },
  tx: TransactionClient,
  input: {
    conversationId: string;
    messageId: string;
    userId: string;
    message: MessageRow;
    body: EditMessageBody;
    attachmentsChanged: { changed: boolean; delta: VaultAttachmentDelta };
    mentionMatches: string[];
    nextMentioned: string[];
    previousEver: string[];
    everMentioned: string[];
    directNewMentioned: string[];
  },
): Promise<MessageRow> {
  const {
    conversationId,
    messageId,
    userId,
    message,
    body,
    attachmentsChanged,
    mentionMatches,
    nextMentioned,
    previousEver,
    everMentioned,
    directNewMentioned,
  } = input;
  await deps.vault.applyMessageEdited(tx, message, body, attachmentsChanged);
  if (message.text !== body.text && deps.backlinks) {
    await deps.backlinks.applyEdited(tx, message, body.text, userId);
  }
  const editArgs = [
    conversationId,
    messageId,
    userId,
    body.text,
    nextMentioned,
    everMentioned,
    tx,
  ] as const;
  const updated =
    body.notifyReaders === true
      ? await deps.lifecycle.updateEditText(...editArgs, body.textFormat, true)
      : body.textFormat !== undefined
        ? await deps.lifecycle.updateEditText(...editArgs, body.textFormat)
        : await deps.lifecycle.updateEditText(...editArgs);
  if (message.text !== body.text && mentionMatches.length > 0) {
    const rootId = message.threadRootId ?? messageId;
    const maxThreadSeq =
      typeof deps.messages?.findMaxThreadSeq === 'function'
        ? await deps.messages.findMaxThreadSeq(conversationId, rootId, tx)
        : null;
    // При правке корневого поста или не-последнего ответа ставим watermark на текущий хвост треда,
    // чтобы не подсветить непрочитанными старые ответы после редактируемого сообщения (#1677).
    const watermarkOverride =
      maxThreadSeq !== null && (message.threadRootId === null || updated.seq < maxThreadSeq)
        ? maxThreadSeq
        : undefined;
    await addMentionWatchers(
      deps.threadParticipants,
      tx,
      rootId,
      mentionMatches,
      userId,
      updated.seq,
      watermarkOverride,
    );
  }
  await emitMessageEditedEvent(deps.eventBus, tx, {
    conversationId,
    messageId,
    userId,
    updated,
    nextMentioned,
    previousEver,
    directNewMentioned,
    ...(body.notifyReaders === true ? { notifyReaders: true } : {}),
  });
  return updated;
}
