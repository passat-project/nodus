import { Injectable, Optional } from '@nestjs/common';
import {
  DIRECTORY_EVENTS,
  type DomainEvent,
  type DomainEventHandler,
  type UserEmailChangedPayload,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { AuthRepository } from '../auth.repository.js';
import { RevokedUsersStore } from '../revoked-users.store.js';

/**
 * Критичный подписчик `directory.user.email_changed` (#2043):
 * - при смене логина другому активному сотруднику (`revokeSessions: true`, без `keepSessionId`)
 *   отзывает все его сессии до события (`revokeSessionsBefore`), гасит `sid` и `admin-exp:<sid>`
 *   и ставит стоп-лист `revoked-before:<userId>` (+5 с) — мгновенный выход со всех устройств;
 * - при смене собственного логина администратором (`keepSessionId`) отзывает только чужие
 *   сессии, гасит их `sid`/`admin-exp:<sid>`, ставит `revoked-before` с `marginSeconds: -1`
 *   и эмитит `USER_SESSIONS_REVOKED` (`allowReauth: true`, `revokedSessionIds`), чтобы чужие
 *   устройства разлогинились сразу, а текущая сессия бесшовно обновила JWT с новым email.
 */
@Injectable()
export class UserEmailChangedHandler implements DomainEventHandler<UserEmailChangedPayload> {
  static readonly eventType = DIRECTORY_EVENTS.USER_EMAIL_CHANGED;
  /** Критичный обработчик отзыва доступа: не снимается с повторов и завершается до fanout (W1-07). */
  static readonly critical = true;

  constructor(
    private readonly authRepository: AuthRepository,
    private readonly revokedUsers: RevokedUsersStore,
    @Optional() private readonly txRunner?: TransactionRunner,
    @Optional() private readonly eventBus?: EventBus,
  ) {}

  async handle(event: DomainEvent<UserEmailChangedPayload>): Promise<void> {
    const { userId, revokeSessions, keepSessionId } = event.payload ?? {};
    if (!userId || revokeSessions !== true) return;
    const eventAt = new Date(event.createdAt);

    if (keepSessionId) {
      let revokedIds: string[];
      if (this.txRunner && this.eventBus) {
        revokedIds = await this.txRunner.run(async (tx) => {
          const ids =
            (await this.authRepository.revokeAllSessions(userId, keepSessionId, tx)) ?? [];
          await this.eventBus!.emit(
            tx,
            DIRECTORY_EVENTS.USER_SESSIONS_REVOKED,
            { userId, allowReauth: true, revokedSessionIds: ids },
            { actorId: userId, aggregateType: 'user', aggregateId: userId },
          );
          return ids;
        });
      } else {
        revokedIds = (await this.authRepository.revokeAllSessions(userId, keepSessionId)) ?? [];
      }
      for (const sid of revokedIds) {
        await this.revokedUsers.revokeSession(sid);
        await this.revokedUsers.setAdminModeOff(sid);
      }
      await this.revokedUsers.revoke(userId, eventAt, { marginSeconds: -1 });
      return;
    }

    // Сначала PG: отзыв всех сессий до события и сброс `admin_elevated_until`;
    // повторная доставка после сбоя Redis идемпотентно вернёт недавно отозванные `sid`.
    const revokedIds = (await this.authRepository.revokeSessionsBefore(userId, eventAt)) ?? [];
    for (const sid of revokedIds) {
      await this.revokedUsers.revokeSession(sid);
      await this.revokedUsers.setAdminModeOff(sid);
    }
    await this.revokedUsers.revoke(userId, eventAt);
  }
}
