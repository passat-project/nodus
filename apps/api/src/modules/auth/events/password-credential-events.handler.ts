import { Injectable } from '@nestjs/common';
import { DIRECTORY_EVENTS, type DomainEvent, type DomainEventHandler } from '@nodus/contracts';

import { AuthRepository } from '../auth.repository.js';
import { RevokedUsersStore } from '../revoked-users.store.js';

interface PasswordEventPayload {
  userId: string;
}

/**
 * Сдвиг отсечки для `USER_PASSWORD_CHANGED`: `RevokedUsersStore.revoke` добавляет
 * 5-секундный запас (`REVOKE_MARGIN_SECONDS = 5`), поэтому `-6_000 мс` выставляет
 * `revoked-before = floor(eventTime / 1000) - 1`. Старые access-токены мгновенно
 * гасятся (в т.ч. при самостоятельном сбросе #1486 без `USER_PASSWORD_RESET_ISSUED`),
 * а свежий авто-вход пользователя в ту же секунду не отклоняется (аналогично SEC-06
 * в `AuthService.changePassword`).
 */
const PASSWORD_CHANGED_REVOKE_OFFSET_MS = 6_000;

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
      await this.revokedUsers.revoke(
        userId,
        new Date(eventAt.getTime() - PASSWORD_CHANGED_REVOKE_OFFSET_MS),
      );
    }
  }
}
