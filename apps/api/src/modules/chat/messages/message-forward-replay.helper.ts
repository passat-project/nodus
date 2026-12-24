import type { ForwardMessagesBody } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type {
  ConversationsRepository,
  MemberRow,
} from '../conversations/conversations.repository.js';
import type { MessageRow } from './message-row.js';
import type { MessagesWriteRepository } from './messages-write.repository.js';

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
  const keys = [
    `${baseKey}:c`,
    ...Array.from({ length: body.messageIds.length + 1 }, (_, i) => `${baseKey}:${i}`),
  ];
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
