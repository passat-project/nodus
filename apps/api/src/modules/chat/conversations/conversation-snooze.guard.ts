import { ErrorCode, totalUnreadBuckets } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { ConversationsRepository } from './conversations.repository.js';

/** Отметка «Посмотреть позже» допустима только у прочитанной беседы (#1960). */
export async function assertSnoozable(
  repo: Pick<ConversationsRepository, 'unreadBucketsFor'>,
  conversationId: string,
  userId: string,
  tx: TransactionClient,
): Promise<void> {
  if (totalUnreadBuckets(await repo.unreadBucketsFor(conversationId, userId, tx)) > 0) {
    throw new DomainException(
      ErrorCode.CHAT_SNOOZE_UNREAD,
      'Cannot snooze a conversation with unread messages',
    );
  }
}
