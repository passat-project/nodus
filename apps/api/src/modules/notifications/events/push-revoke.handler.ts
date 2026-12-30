import { Injectable } from '@nestjs/common';
import {
  DIRECTORY_EVENTS,
  type DomainEvent,
  type DomainEventHandler,
  type UserSessionRevokedPayload,
} from '@nodus/contracts';

import { WebPushService } from '../web-push.service.js';

interface UserIdPayload {
  userId: string;
  allowReauth?: boolean;
  revokedSessionIds?: string[];
}

/**
 * Подписчики отзыва Web Push-подписок сотрудника при событиях безопасности (#1283, ADR-0064):
 * деактивация учётной записи, «выйти на всех устройствах», отзыв конкретной сессии,
 * сброс и смена пароля.
 */
@Injectable()
export class PushRevokeOnDeactivatedHandler implements DomainEventHandler<UserIdPayload> {
  static readonly eventType = DIRECTORY_EVENTS.USER_DEACTIVATED;

  constructor(private readonly webPush: WebPushService) {}

  async handle(event: DomainEvent<UserIdPayload>): Promise<void> {
    if (!event.payload.userId) return;
    await this.webPush.revokeAllForUser(event.payload.userId);
  }
}

@Injectable()
export class PushRevokeOnSessionsRevokedHandler implements DomainEventHandler<UserIdPayload> {
  static readonly eventType = DIRECTORY_EVENTS.USER_SESSIONS_REVOKED;

  constructor(private readonly webPush: WebPushService) {}

  async handle(event: DomainEvent<UserIdPayload>): Promise<void> {
    const { userId, allowReauth, revokedSessionIds } = event.payload;
    if (!userId) return;
    // Если текущая сессия сохранена (например, при смене пароля) и известен список отозванных —
    // отзываем только отозванные сессии и непривязанные legacy-подписки; иначе чистим всё.
    if (allowReauth === true && Array.isArray(revokedSessionIds)) {
      await this.webPush.revokeForSessions(userId, revokedSessionIds, true);
      return;
    }
    await this.webPush.revokeAllForUser(userId);
  }
}

/** Подписчик отзыва отдельной сессии (`logout`, `DELETE /auth/sessions/:id`, reuse-детекция). */
@Injectable()
export class PushRevokeOnSessionRevokedHandler implements DomainEventHandler<UserSessionRevokedPayload> {
  static readonly eventType = DIRECTORY_EVENTS.USER_SESSION_REVOKED;

  constructor(private readonly webPush: WebPushService) {}

  async handle(event: DomainEvent<UserSessionRevokedPayload>): Promise<void> {
    const { userId, sessionId } = event.payload;
    if (!userId || !sessionId) return;
    await this.webPush.revokeForSession(userId, sessionId);
  }
}

@Injectable()
export class PushRevokeOnPasswordResetHandler implements DomainEventHandler<UserIdPayload> {
  static readonly eventType = DIRECTORY_EVENTS.USER_PASSWORD_RESET_ISSUED;

  constructor(private readonly webPush: WebPushService) {}

  async handle(event: DomainEvent<UserIdPayload>): Promise<void> {
    if (!event.payload.userId) return;
    await this.webPush.revokeAllForUser(event.payload.userId);
  }
}

@Injectable()
export class PushRevokeOnPasswordChangedHandler implements DomainEventHandler<UserIdPayload> {
  static readonly eventType = DIRECTORY_EVENTS.USER_PASSWORD_CHANGED;

  constructor(private readonly webPush: WebPushService) {}

  async handle(event: DomainEvent<UserIdPayload>): Promise<void> {
    if (!event.payload.userId) return;
    await this.webPush.revokeAllForUser(event.payload.userId);
  }
}

/** Подписчик отзыва Web Push-подписок при смене рабочей почты (логина) другого активного сотрудника (#2043).
 *  При смене собственного логина (`keepSessionId`) чужие устройства чистит `USER_SESSIONS_REVOKED`. */
@Injectable()
export class PushRevokeOnEmailChangedHandler implements DomainEventHandler<
  UserIdPayload & { revokeSessions?: boolean; keepSessionId?: string }
> {
  static readonly eventType = DIRECTORY_EVENTS.USER_EMAIL_CHANGED;

  constructor(private readonly webPush: WebPushService) {}

  async handle(
    event: DomainEvent<UserIdPayload & { revokeSessions?: boolean; keepSessionId?: string }>,
  ): Promise<void> {
    if (
      !event.payload.userId ||
      event.payload.revokeSessions !== true ||
      Boolean(event.payload.keepSessionId)
    ) {
      return;
    }
    await this.webPush.revokeAllForUser(event.payload.userId);
  }
}
