import type {
  TransactionClient,
  TransactionRunner,
} from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { ProjectChatReader } from '../../projects/ports/project-reader.port.js';
import type { TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import { assertProjectConversationAccess } from '../messages/project-conversation-access.helper.js';
import { canViewTaskConversation } from '../messages/task-conversation-access.helper.js';
import { requireConversationAction } from './conversation-guards.js';
import type { ConversationMembersRepository } from './conversation-members.repository.js';
import { assertSnoozable } from './conversation-snooze.guard.js';
import type { ConversationsRepository } from './conversations.repository.js';

/** Патч персональных настроек участника беседы (`PATCH /chat/conversations/:id`, #1511, #2021). */
export interface ConversationMemberPatch {
  pinned?: boolean;
  muted?: boolean;
  mutedUntil?: string | null;
  muteMode?: 'all' | 'sound_only';
  snoozed?: boolean;
  hidden?: boolean;
}

/**
 * Обновляет персональные настройки участника беседы (pinned/muted/mutedUntil/muteMode/snoozed/hidden)
 * с проверкой членства, видимости в ИИ-контексте и доступа к задаче ДО транзакции (defense-in-depth, #1714, #2021).
 */
export async function executePatchConversationMember(
  deps: {
    repo: Pick<
      ConversationsRepository,
      'findMembership' | 'findTypeAndPermissions' | 'findTaskId' | 'unreadBucketsFor'
    >;
    memberships: Pick<ConversationMembersRepository, 'updateMemberSettings'>;
    txRunner: Pick<TransactionRunner, 'run'>;
    taskChat: Pick<TaskChatReader, 'canView'>;
    projectChat?: Pick<ProjectChatReader, 'canView'>;
    assertAiVisible: (conversationId: string) => Promise<void>;
    emitUserState: (tx: TransactionClient, userId: string, conversationId: string) => Promise<void>;
  },
  actorOrUserId: string | { id: string; permissions: readonly string[] },
  conversationId: string,
  patch: ConversationMemberPatch,
): Promise<void> {
  const actor =
    typeof actorOrUserId === 'string'
      ? { id: actorOrUserId, permissions: [] as readonly string[] }
      : actorOrUserId;
  const userId = actor.id;
  if (!(await deps.repo.findMembership(conversationId, userId))) {
    throw DomainException.notFound('Conversation not found');
  }
  await deps.assertAiVisible(conversationId);
  if (typeof deps.repo.findTypeAndPermissions === 'function') {
    const conv = await deps.repo.findTypeAndPermissions(conversationId);
    if (
      conv?.type === 'task' &&
      !(await canViewTaskConversation(
        conv.taskId ? { findTaskId: async () => conv.taskId } : deps.repo,
        deps.taskChat,
        conversationId,
        actor,
      ))
    ) {
      throw DomainException.notFound('Conversation not found');
    }
    if (conv) {
      await assertProjectConversationAccess(
        deps.repo,
        deps.projectChat,
        conversationId,
        actor,
        conv,
      );
    }
  }
  await deps.txRunner.run(async (tx) => {
    if (patch.snoozed === true) {
      await assertSnoozable(deps.repo, conversationId, userId, tx);
    }
    await deps.memberships.updateMemberSettings(conversationId, userId, patch, tx);
    await deps.emitUserState(tx, userId, conversationId);
  });
}

/**
 * Обновляет метаданные беседы (название/аватар) с проверкой права `changeInfo` и эмитом `chat.updated` в одной tx (#186).
 */
export async function executeMutateConversationInfo(
  deps: {
    repo: ConversationsRepository;
    txRunner: Pick<TransactionRunner, 'run'>;
    emitUpdated: (
      tx: TransactionClient,
      conversationId: string,
      actorId: string,
      changes: { title?: string; avatarChanged?: boolean; avatarAction?: 'set' | 'removed' },
    ) => Promise<void>;
  },
  userId: string,
  conversationId: string,
  apply: (tx: TransactionClient) => Promise<boolean>,
  changes: { title?: string; avatarChanged?: boolean; avatarAction?: 'set' | 'removed' },
  checked = false,
): Promise<void> {
  if (!checked) {
    await requireConversationAction(deps.repo, conversationId, userId, 'changeInfo', [
      'group',
      'project_channel',
    ]);
  }
  await deps.txRunner.run(async (tx) => {
    if (!(await apply(tx))) throw DomainException.notFound('Conversation not found');
    await deps.emitUpdated(tx, conversationId, userId, changes);
  });
}
