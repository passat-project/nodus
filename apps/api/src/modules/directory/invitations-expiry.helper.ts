import { DIRECTORY_EVENTS } from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import type { EventBus } from '../../core/events/event-bus.js';
import type { InvitationsRepository } from './invitations.repository.js';
import type { UsersRepository } from './users.repository.js';

/** Итог автоистечения по одной строке (аудит пишет job после коммита). */
export interface ExpiredInvitation {
  userId: string;
  removed: boolean;
}

/** Зависимости обработчика автоистечения приглашений. */
export interface ExpireInvitationsDeps {
  invitations: InvitationsRepository;
  users: UsersRepository;
  eventBus: EventBus;
}

/**
 * Автоистечение приглашений: кандидаты (приглашён, действующей ссылки нет) под
 * `FOR UPDATE SKIP LOCKED`; строку, которую никогда не активировали, — удалить,
 * бывшего сотрудника — вернуть в «Уволен». Аудит — на job.
 */
export async function expireInvitationsInTx(
  deps: ExpireInvitationsDeps,
  limit: number,
  tx: TransactionClient,
): Promise<ExpiredInvitation[]> {
  const candidates = await deps.invitations.lockExpiryCandidates(limit, tx);
  const expired: ExpiredInvitation[] = [];
  for (const candidate of candidates) {
    await deps.eventBus.emit(
      tx,
      DIRECTORY_EVENTS.INVITATION_EXPIRED,
      { userId: candidate.id },
      { actorId: null, aggregateType: 'user', aggregateId: candidate.id },
    );
    if (candidate.activatedAt === null) {
      await deps.invitations.deleteUser(candidate.id, tx);
      await deps.eventBus.emit(
        tx,
        DIRECTORY_EVENTS.USER_DELETED,
        { userId: candidate.id },
        { actorId: null, aggregateType: 'user', aggregateId: candidate.id },
      );
      expired.push({ userId: candidate.id, removed: true });
      continue;
    }
    await deps.users.update(candidate.id, { status: 'deactivated' }, tx);
    await deps.eventBus.emit(
      tx,
      DIRECTORY_EVENTS.USER_DEACTIVATED,
      { userId: candidate.id },
      { actorId: null, aggregateType: 'user', aggregateId: candidate.id },
    );
    expired.push({ userId: candidate.id, removed: false });
  }
  return expired;
}
