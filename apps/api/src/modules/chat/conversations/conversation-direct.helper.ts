import { CHAT_EVENTS } from '@nodus/contracts';

import type {
  TransactionClient,
  TransactionRunner,
} from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { ConversationsWriteRepository } from './conversations-write.repository.js';

/**
 * Find-or-create личной беседы (включая «Избранное» с собой); 404 — нет такого пользователя.
 * Новая беседа — только с действующим сотрудником (#343): с уволенным открывается лишь существующая.
 */
export async function executeFindOrCreateDirect(
  deps: {
    writes: ConversationsWriteRepository;
    txRunner: TransactionRunner;
    eventBus: EventBus;
    userProfiles: UserProfileReader;
  },
  userId: string,
  peerId: string,
): Promise<{ id: string; created: boolean }> {
  // Нормализуем UUID к каноничному lowercase для корректной дедупликации и outbox-событий (#1916).
  const normalizedUserId = userId.toLowerCase();
  const normalizedPeerId = peerId.toLowerCase();
  if ((await deps.userProfiles.findRefs([normalizedPeerId])).length === 0) {
    throw DomainException.notFound('User not found');
  }
  const peerActive = (await deps.userProfiles.filterActiveUserIds([normalizedPeerId])).length === 1;
  return deps.txRunner.run(async (tx) => {
    const created = await deps.writes.findOrCreateDirect(
      normalizedUserId,
      normalizedPeerId,
      tx,
      peerActive,
    );
    if (!created) throw DomainException.notFound('User not found');
    if (created.created) {
      await deps.eventBus.emit(
        tx,
        CHAT_EVENTS.CONVERSATION_CREATED,
        {
          conversationId: created.id,
          type: 'direct',
          title: null,
          createdBy: normalizedUserId,
          memberIds: [...new Set([normalizedUserId, normalizedPeerId])],
        },
        { actorId: normalizedUserId, aggregateType: 'conversation', aggregateId: created.id },
      );
    }
    return created;
  });
}

/** Эмитит событие персональных настроек участника беседы (для синхронизации вкладок). */
export function emitConversationUserState(
  eventBus: EventBus,
  tx: TransactionClient,
  userId: string,
  conversationId: string,
) {
  return eventBus.emit(
    tx,
    CHAT_EVENTS.USER_STATE_CHANGED,
    { userId, conversationId },
    { actorId: userId, aggregateType: 'conversation' as const, aggregateId: conversationId },
  );
}

/** Эмитит событие обновления реквизитов беседы (название, аватар). */
export function emitConversationUpdated(
  eventBus: EventBus,
  tx: TransactionClient,
  conversationId: string,
  actorId: string,
  changes: { title?: string; avatarChanged?: boolean; avatarAction?: 'set' | 'removed' },
) {
  return eventBus.emit(
    tx,
    CHAT_EVENTS.CONVERSATION_UPDATED,
    { conversationId, ...changes },
    { actorId, aggregateType: 'conversation' as const, aggregateId: conversationId },
  );
}
