import { ErrorCode } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { ConversationsRepository } from '../conversations/conversations.repository.js';

/**
 * Общая проверка запрета отправки и пересылки новых сообщений в личный чат (`direct`)
 * с уволенным сотрудником (#1686). Используется и в `executeSendInTx`, и в
 * `MessageActionsService.forward`, чтобы пересылка не обходила `409 CHAT_PEER_DEACTIVATED`.
 * Предпочитает `findDeactivatedUserIds`, чтобы не помечать `invited` как «уволенного».
 */
export async function assertDirectPeerActive(
  deps: {
    conversations: Pick<ConversationsRepository, 'listMembers'>;
    userProfiles?: Pick<UserProfileReader, 'filterActiveUserIds' | 'findDeactivatedUserIds'>;
  },
  conversationId: string,
  conversationType: string,
  senderId: string,
  tx: TransactionClient,
): Promise<void> {
  if (conversationType !== 'direct' || !deps.userProfiles) return;
  const members = await deps.conversations.listMembers([conversationId], tx);
  const peer = members.find((m) => m.userId !== senderId);
  if (!peer) return;
  if (deps.userProfiles.findDeactivatedUserIds) {
    const deactivated = await deps.userProfiles.findDeactivatedUserIds([peer.userId], tx);
    if (deactivated.length === 0) return;
  } else if (deps.userProfiles.filterActiveUserIds) {
    const active = await deps.userProfiles.filterActiveUserIds([peer.userId], tx);
    if (active.length > 0) return;
  } else {
    return;
  }
  throw new DomainException(
    ErrorCode.CHAT_PEER_DEACTIVATED,
    'Peer is deactivated; sending messages is unavailable',
    undefined,
    409,
  );
}
