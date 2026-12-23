import { Injectable } from '@nestjs/common';
import { DIRECTORY_EVENTS, type DomainEvent, type DomainEventHandler } from '@nodus/contracts';

import { AuthRepository } from '../auth.repository.js';
import { RevokedUsersStore } from '../revoked-users.store.js';

interface PasswordEventPayload {
  userId: string;
}

/**
 * Подписчик `directory.user.password_reset_issued` и
 * `directory.user.password_changed` (#101, #1486).
 *
 * Выпуск админской reset-ссылки (`USER_PASSWORD_RESET_ISSUED`): гасим refresh-сессии
 * И ставим стоп-лист access-токенов (момент события + штатный запас, #333) —
 * сотрудник теряет доступ сразу, а не через 15 минут.
 *
 * Смена пароля (`USER_PASSWORD_CHANGED`): гасим все сессии ДО события (включая их `sid`
 * в Redis, идемпотентно на ретраях) и ставим стоп-лист access-токенов с отсечкой `marginSeconds: -1`,
 * чтобы ранее выданные сессии были заблокированы по `sid`, а немедленный авто-вход после сброса
 * пароля в ту же секунду не получал 401 (#1486, W1-03).
 * Идемпотентен: повторный updateMany — no-op, маркер пишется только вперёд.
 */
@Injectable()
export class PasswordCredentialEventsHandler implements DomainEventHandler<PasswordEventPayload> {
  static readonly eventTypes = [
    DIRECTORY_EVENTS.USER_PASSWORD_RESET_ISSUED,
    DIRECTORY_EVENTS.USER_PASSWORD_CHANGED,
  ] as const;
  /** Критичный обработчик отзыва при смене/сбросе пароля: завершается до fanout (W1-07, W1-17). */
  static readonly critical = true;

  constructor(
    private readonly authRepository: AuthRepository,
    private readonly revokedUsers: RevokedUsersStore,
  ) {}

  async handle(event: DomainEvent<PasswordEventPayload>): Promise<void> {
    const { userId } = event.payload;
    if (!userId) return;
    const eventAt = new Date(event.createdAt);
    // Гасим только сессии, существовавшие до события: авто-вход после
    // установки пароля (#101) создаёт новую сессию ПОЗЖЕ и не должна быть
    // отозвана повторной доставкой password_changed.
    const revokedIds = (await this.authRepository.revokeSessionsBefore(userId, eventAt)) ?? [];
    for (const sid of revokedIds) {
      await this.revokedUsers.revokeSession(sid);
    }
    if (event.type === DIRECTORY_EVENTS.USER_PASSWORD_RESET_ISSUED) {
      await this.revokedUsers.revoke(userId, eventAt);
      return;
    }
    if (event.type === DIRECTORY_EVENTS.USER_PASSWORD_CHANGED) {
      await this.revokedUsers.revoke(userId, eventAt, { marginSeconds: -1 });
    }
  }
}
