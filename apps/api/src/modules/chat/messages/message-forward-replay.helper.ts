import type { ForwardMessagesBody } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { CalendarPrivacyReader } from '../../calendar/ports/calendar-privacy-reader.port.js';
import type { LetterChatReader } from '../../correspondence/ports/letter-chat-reader.port.js';
import type {
  ProjectActor,
  ProjectChatReader,
  ProjectReader,
} from '../../projects/ports/project-reader.port.js';
import type { TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import { assertConversationVisibleForAi } from '../conversations/conversation-ai-privacy.js';
import type {
  ConversationsRepository,
  MemberRow,
} from '../conversations/conversations.repository.js';
import { resolveChatPopupMasked } from './conversation-popup-mask.helper.js';
import { resolveMentionTargets } from './mentions.js';
import type { MessageRow } from './message-row.js';
import type { MessagesWriteRepository } from './messages-write.repository.js';
import { assertProjectConversationsAccess } from './project-conversation-access.helper.js';
import { assertTaskConversationsAccess } from './task-conversation-access.helper.js';

/** Формирует набор идемпотентных ключей блока пересылки (`:c` + `:0..:N`, #317, #2006). */
export function buildForwardIdempotencyKeys(baseKey: string, messageCount: number): string[] {
  return [`${baseKey}:c`, ...Array.from({ length: messageCount + 1 }, (_, i) => `${baseKey}:${i}`)];
}

/**
 * Replay пересылки по `(author, client_message_id)` (вынесено из `MessageActionsService`, I5):
 * ключи блока — `${baseKey}:c` (комментарий) и `${baseKey}:${i}` (копии).
 * Если блок уже зафиксирован в целевой беседе — возвращает те же строки без побочных эффектов;
 * если ключ занят в другой беседе — выбрасывает 409 `CONFLICT`.
 */
export async function findForwardReplay(
  deps: {
    writes: Pick<MessagesWriteRepository, 'findExistingByKeys'>;
    conversations: Pick<ConversationsRepository, 'listMembers'>;
  },
  userId: string,
  targetConversationId: string,
  baseKey: string,
  body: ForwardMessagesBody,
  tx: TransactionClient,
): Promise<{ rows: MessageRow[]; members: MemberRow[] } | null> {
  const keys = buildForwardIdempotencyKeys(baseKey, body.messageIds.length);
  const existing = await deps.writes.findExistingByKeys(userId, keys, tx);
  if (existing.length === 0) return null;
  if (existing.some((row) => row.conversationId !== targetConversationId)) {
    throw DomainException.conflict('Idempotency-Key already used for another message');
  }
  return {
    rows: existing,
    members: await deps.conversations.listMembers([targetConversationId], tx),
  };
}

/**
 * Выполняет pre-tx подготовку пересылки до открытия транзакции и клонирования вложений (#2006, I5):
 * проверяет видимость задач (#1714) и облачного ИИ-контура (ADR-0044/0050), резолвит упоминания
 * комментария (#239) и маскирование десктоп-попапа.
 */
export async function prepareForwardPreTx(
  deps: {
    conversations: ConversationsRepository;
    userProfiles: UserProfileReader;
    letterChat?: LetterChatReader;
    taskChat?: TaskChatReader;
    projectChat?: ProjectChatReader;
    projectReader?: ProjectReader;
    calendarPrivacy?: CalendarPrivacyReader;
  },
  ctx: {
    actor: ProjectActor;
    targetConversationId: string;
    body: ForwardMessagesBody;
  },
): Promise<{
  assertAiVisible: (tx?: TransactionClient) => Promise<void>;
  commentMentions: string[];
  masked: boolean;
}> {
  const { actor, targetConversationId, body } = ctx;
  const userId = actor.id;
  await assertTaskConversationsAccess(
    deps.conversations,
    deps.taskChat,
    [targetConversationId, body.sourceConversationId],
    actor,
  );
  await assertProjectConversationsAccess(
    deps.conversations,
    deps.projectChat,
    [targetConversationId, body.sourceConversationId],
    actor,
  );
  const aiReaders = {
    letterChat: deps.letterChat,
    taskChat: deps.taskChat,
    projectReader: deps.projectReader,
  };
  const assertAiVisible = async (tx?: TransactionClient) => {
    await assertConversationVisibleForAi(deps.conversations, targetConversationId, aiReaders, tx);
    if (body.sourceConversationId !== targetConversationId) {
      await assertConversationVisibleForAi(
        deps.conversations,
        body.sourceConversationId,
        aiReaders,
        tx,
      );
    }
  };
  await assertAiVisible();
  const commentMentions =
    body.comment !== undefined
      ? await resolveMentionTargets(
          deps.userProfiles,
          deps.conversations,
          targetConversationId,
          body.comment,
          userId,
        )
      : [];
  const masked = await resolveChatPopupMasked({
    conversations: deps.conversations,
    letterChat: deps.letterChat,
    taskChat: deps.taskChat,
    projectReader: deps.projectReader,
    calendarPrivacy: deps.calendarPrivacy,
    conversationId: targetConversationId,
  });
  return { assertAiVisible, commentMentions, masked };
}
