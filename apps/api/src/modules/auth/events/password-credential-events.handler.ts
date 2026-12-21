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
 * Смена пароля (`USER_PASSWORD_CHANGED`): гасим все сессии ДО события и ставим
 * стоп-лист access-токенов с отсечкой `floor(eventTime / 1000) - 1` (чтобы закрыть
 * старые access-JWT и при самостоятельном сбросе «Забыли пароль?» #1486, не мешая
 * авто-входу после принятия ссылки).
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
    await this.authRepository.revokeSessionsBefore(userId, eventAt);
    if (event.type === DIRECTORY_EVENTS.USER_PASSWORD_RESET_ISSUED) {
      await this.revokedUsers.revoke(userId, eventAt);
      return;
    }
    if (event.type === DIRECTORY_EVENTS.USER_PASSWORD_CHANGED) {
      await this.revokedUsers.revoke(userId, eventAt, { marginSeconds: -1 });
    }
  }
}
