import { MENTION_ALL_ID, type EditMessageBody } from '@nodus/contracts';

import type { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { FileStorage } from '../../../core/ports/file-storage.port.js';
import type { FileTextPurger } from '../../../core/ports/file-text-purger.port.js';
import type { StorageUsageRegistry } from '../../../core/ports/storage-usage.registry.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { LetterChatReader } from '../../correspondence/ports/letter-chat-reader.port.js';
import type { ProjectChatReader, ProjectReader } from '../../projects/ports/project-reader.port.js';
import type { TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import type { BacklinksWriteRepository } from '../backlinks/backlinks-write.repository.js';
import { assertConversationVisibleForAi } from '../conversations/conversation-ai-privacy.js';
import type {
  ConversationsRepository,
  MemberRow,
} from '../conversations/conversations.repository.js';
import type { VaultWriteRepository } from '../vault/vault-write.repository.js';
import type { AttachmentsRepository } from './attachments.repository.js';
import { everMentionedFromMatches, resolveMentionTargets } from './mentions.js';
import { readEverMentionedUserIds } from './message-dto.mapper.js';
import { readMentionedUserIds } from './message-mentioned.js';
import type { MessageRow } from './message-row.js';
import {
  assertMessageEditable,
  purgeOrphanAttachmentsAfterEdit,
  syncEditAttachments,
} from './messages-edit-attachments.js';
import type { MessagesLifecycleRepository } from './messages-lifecycle.repository.js';
import { applyMessageEditMutation } from './messages-send-guards.js';
import { isConfidentialConversation } from './messages-send-prepare.js';
import type { MessagesRepository } from './messages.repository.js';
import { assertProjectConversationAccess } from './project-conversation-access.helper.js';
import {
  assertTaskConversationAccess,
  normalizeTaskChatActor,
  type TaskChatActor,
} from './task-conversation-access.helper.js';
import type { ThreadParticipantsRepository } from './thread-participants.repository.js';

/** Зависимости транзакции правки сообщения (вынесено из `MessagesService`, I5). */
export interface EditMessageDeps {
  repo: MessagesRepository;
  lifecycle: MessagesLifecycleRepository;
  attachmentsRepo: AttachmentsRepository;
  conversations: ConversationsRepository;
  txRunner: TransactionRunner;
  eventBus: EventBus;
  userProfiles: UserProfileReader;
  threadParticipants: ThreadParticipantsRepository;
  vault: VaultWriteRepository;
  projectChat?: ProjectChatReader;
  taskChat?: TaskChatReader;
  letterChat?: LetterChatReader;
  fileTextPurger?: FileTextPurger;
  backlinks?: BacklinksWriteRepository;
  storage?: FileStorage;
  usageRegistry?: StorageUsageRegistry;
  projectReader?: ProjectReader;
}

/**
 * Правка сообщения (#188, #239, #1238, #1714): синхронная проверка видимости задачи
 * и приватности ДО транзакции, затем атомарная синхронизация текста, вложений,
 * упоминаний, витрины и обратных ссылок + пост-коммит очистка отвязанных файлов.
 */
export async function executeEditMessage(
  deps: EditMessageDeps,
  actorOrUserId: string | TaskChatActor,
  conversationId: string,
  messageId: string,
  body: EditMessageBody,
): Promise<{ message: MessageRow; members: MemberRow[] }> {
  const actor = normalizeTaskChatActor(actorOrUserId);
  const userId = actor.id;
  await assertTaskConversationAccess(deps.conversations, deps.taskChat, conversationId, actor);
  await assertProjectConversationAccess(
    deps.conversations,
    deps.projectChat,
    conversationId,
    actor,
  );
  await assertConversationVisibleForAi(deps.conversations, conversationId, {
    letterChat: deps.letterChat,
    taskChat: deps.taskChat,
    projectReader: deps.projectReader,
  });
  const mentionMatches = await resolveMentionTargets(
    deps.userProfiles,
    deps.conversations,
    conversationId,
    body.text,
    userId,
  );
  const skipOcr =
    body.attachmentIds === undefined
      ? false
      : await isConfidentialConversation(
          deps.conversations,
          deps.letterChat,
          deps.taskChat,
          conversationId,
          undefined,
          deps.projectReader,
        );
  let removedFileIds: string[] = [];
  const result = await deps.txRunner.run(async (tx) => {
    if (!(await deps.conversations.findMembership(conversationId, userId, tx))) {
      throw DomainException.notFound('Conversation not found');
    }
    const message = assertMessageEditable(
      await deps.repo.findByIdInConversation(conversationId, messageId, tx),
      userId,
    );
    // Состав вложений правки — messages-edit-attachments.ts (#188, I5).
    const attachmentsChanged = await syncEditAttachments(
      {
        repo: deps.repo,
        attachmentsRepo: deps.attachmentsRepo,
        eventBus: skipOcr ? undefined : deps.eventBus,
      },
      messageId,
      userId,
      body,
      tx,
    );
    removedFileIds = attachmentsChanged.removedFileIds;
    // Накопительное множество упомянутых ДО правки (#239): ever хранит
    // ТОКЕНЫ (личные тэги + сентинел «Все», без разворота).
    const previousEver = readEverMentionedUserIds(message);
    const tokenIds = everMentionedFromMatches(body.text, userId, mentionMatches);
    const directNewMentioned = tokenIds.filter((id) => id !== MENTION_ALL_ID);
    let updated = message;
    const formatChanged =
      body.textFormat !== undefined && body.textFormat !== (message.textFormat ?? 'plain');
    if (message.text !== body.text || formatChanged || attachmentsChanged.changed) {
      const nextMentioned =
        message.text !== body.text ? mentionMatches : readMentionedUserIds(message);
      const everMentioned = Array.from(new Set([...previousEver, ...tokenIds]));
      updated = await applyMessageEditMutation(
        {
          vault: deps.vault,
          backlinks: deps.backlinks,
          lifecycle: deps.lifecycle,
          messages: deps.repo,
          threadParticipants: deps.threadParticipants,
          eventBus: deps.eventBus,
        },
        tx,
        {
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
        },
      );
    }
    return {
      message: updated,
      members: await deps.conversations.listMembers([conversationId], tx),
    };
  });
  // #1238 (F1), #1264: отвязанные при правке осиротевшие вложения уходят в корзину ПОСЛЕ коммита tx.
  await purgeOrphanAttachmentsAfterEdit(deps.attachmentsRepo, deps.fileTextPurger, removedFileIds, {
    storage: deps.storage,
    usageRegistry: deps.usageRegistry,
    actorId: userId,
  });
  return result;
}
