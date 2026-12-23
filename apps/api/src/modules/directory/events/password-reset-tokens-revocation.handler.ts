import { Injectable } from '@nestjs/common';
import { DIRECTORY_EVENTS, type DomainEvent, type DomainEventHandler } from '@nodus/contracts';

import { InvitationsRepository } from '../invitations.repository.js';

interface TokenRevocationEventPayload {
  userId?: string;
}

/**
 * Критичный outbox-обработчик отзыва активных `reset`-токенов при смене пароля,
 * завершении всех сессий (`logoutAll` / `changePassword`) и деактивации (W9-03):
 * гасит только токены, созданные не позже `event.createdAt`, чтобы задержанная
 * доставка не аннулировала более свежую ссылку сброса.
 */
@Injectable()
export class PasswordResetTokensRevocationHandler implements DomainEventHandler<TokenRevocationEventPayload> {
  static readonly eventTypes = [
    DIRECTORY_EVENTS.USER_SESSIONS_REVOKED,
    DIRECTORY_EVENTS.USER_PASSWORD_CHANGED,
    DIRECTORY_EVENTS.USER_DEACTIVATED,
  ] as const;
  /** Критичный обработчик: не снимается с повторов при временных сбоях БД. */
  static readonly critical = true;

  constructor(private readonly invitations: InvitationsRepository) {}

  async handle(event: DomainEvent<TokenRevocationEventPayload>): Promise<void> {
    const userId = event.payload?.userId;
    if (typeof userId !== 'string' || userId.length === 0) return;
    await this.invitations.revokeActiveBefore(
      userId.toLowerCase(),
      'reset',
      new Date(event.createdAt),
    );
  }
}
