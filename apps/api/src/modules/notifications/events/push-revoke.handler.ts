import { Injectable } from '@nestjs/common';
import { DIRECTORY_EVENTS, type DomainEvent, type DomainEventHandler } from '@nodus/contracts';

import { WebPushService } from '../web-push.service.js';

interface UserIdPayload {
  userId: string;
}

/**
 * Подписчики отзыва Web Push-подписок сотрудника при критических событиях безопасности (#1283, ADR-0064):
 * деактивация учётной записи, «выйти на всех устройствах», сброс и смена пароля.
 * Гарантирует, что украденный или уволенный телефон перестаёт получать push-уведомления.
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
    if (!event.payload.userId) return;
    await this.webPush.revokeAllForUser(event.payload.userId);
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
