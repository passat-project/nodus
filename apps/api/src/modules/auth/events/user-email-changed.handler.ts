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
 * - при смене логина другому активному сотруднику или при потере серверного надзора
 *   (`revokeSessions: true`, без `keepSessionId`) отзывает все сессии до события
 *   (`revokeSessionsBefore`), гасит `sid` и `admin-exp:<sid>` и ставит стоп-лист (+5 с);
 * - при смене собственного логина без потери надзора (`keepSessionId`) отзывает только
 *   чужие сессии до момента `eventAt` (`revokeOtherSessionsBefore`), эмитит
 *   `USER_SESSIONS_REVOKED` строго когда `newlyRevokedIds.length > 0` (идемпотентность
 *   на ретраях Redis без дублей в `events`), гасит все `allRevokedIds` и ставит
 *   `revoked-before` с `marginSeconds: -1` (в паре с отзывом чужих сессий по `sid`,
 *   чтобы немедленный `tryRefresh()` текущей сессии в ту же секунду не отклонялся).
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
      let allRevokedIds: string[];
      if (this.txRunner && this.eventBus) {
        allRevokedIds = await this.txRunner.run(async (tx) => {
          const result = await this.authRepository.revokeOtherSessionsBefore(
            userId,
            eventAt,
            keepSessionId,
            tx,
          );
          if (result.newlyRevokedIds.length > 0) {
            await this.eventBus!.emit(
              tx,
              DIRECTORY_EVENTS.USER_SESSIONS_REVOKED,
              {
                userId,
                allowReauth: true,
                revokedSessionIds: result.newlyRevokedIds,
              },
              { actorId: userId, aggregateType: 'user', aggregateId: userId },
            );
          }
          return result.allRevokedIds;
        });
      } else {
        const result = await this.authRepository.revokeOtherSessionsBefore(
          userId,
          eventAt,
          keepSessionId,
        );
        allRevokedIds = result.allRevokedIds;
      }
      for (const sid of allRevokedIds) {
        await this.revokedUsers.revokeSession(sid);
        await this.revokedUsers.setAdminModeOff(sid);
      }
      // marginSeconds: -1 (как в changePassword): чужие сессии уже заблокированы по `sid`,
      // потеря `ADMIN_SUPERVISION_EMAILS` идёт без `keepSessionId`, а немедленный `tryRefresh()`
      // текущей сессии в ту же секунду `eventAt` не попадает под само-отзыв `iat <= revokedBefore`.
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
