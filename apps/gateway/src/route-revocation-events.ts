import type { Server } from 'socket.io';
import { DIRECTORY_EVENTS, type RealtimeEnvelope } from '@nodus/contracts';

import { DIRECTORY_BROADCAST, toAnonymizedDirectoryBroadcast } from './route-directory-events.ts';
import type { LocalRevocationCache } from './revoked.ts';
import { PRESENCE_ROOM, sessionRoom, userRoom } from './rooms.ts';

/** Деактивация сотрудника (directory, payload `{ userId }`) — каталог contracts. */
export const USER_DEACTIVATED_EVENT = DIRECTORY_EVENTS.USER_DEACTIVATED;

/** Выпуск reset-ссылки: старые access-токены уже в стоп-листе API (#101) —
 *  открытые сокеты пользователя тоже рвём (клиент войдёт заново). */
export const USER_PASSWORD_RESET_ISSUED_EVENT = DIRECTORY_EVENTS.USER_PASSWORD_RESET_ISSUED;

/** Фактическая смена пароля: сокеты, открытые по старому паролю, не должны
 *  жить после ротации (легитимный клиент переподключится после входа). */
export const USER_PASSWORD_CHANGED_EVENT = DIRECTORY_EVENTS.USER_PASSWORD_CHANGED;

/** Массовый отзыв сессий (`logout-all` / смена пароля в профиле, SEC-06). */
export const USER_SESSIONS_REVOKED_EVENT = DIRECTORY_EVENTS.USER_SESSIONS_REVOKED;

/** Отзыв одиночной сессии (`logout` / `DELETE /auth/sessions/:id`, W1-04). */
export const USER_SESSION_REVOKED_EVENT = DIRECTORY_EVENTS.USER_SESSION_REVOKED;

/** Смена прав или состава роли (SEC-18): клиенты обязаны перепройти хендшейк со свежим JWT. */
export const ROLE_ACCESS_CHANGED_EVENT = DIRECTORY_EVENTS.ROLE_ACCESS_CHANGED;

/**
 * Обрабатывает события отзыва сессий, деактивации и смены прав роли:
 * обновляет локальный стоп-лист `localRevocations` (W1-07), уведомляет
 * `auth:reauth` при мягкой переавторизации и принудительно рвёт затронутые сокеты.
 * Возвращает `true`, если событие обработано.
 */
export function routeRevocationEvent(
  io: Server,
  envelope: RealtimeEnvelope,
  payload: Record<string, unknown>,
  localRevocations?: LocalRevocationCache,
  onUserRevoked?: (userId: string) => void,
): boolean {
  // Отзыв одиночной сессии (`logout` / `DELETE /auth/sessions/:id`, W1-04):
  // рвём только сокеты в `session:<sid>`, не затрагивая остальные устройства.
  if (envelope.type === USER_SESSION_REVOKED_EVENT) {
    if (typeof payload.sessionId === 'string') {
      localRevocations?.markSessionRevoked(payload.sessionId);
      io.in(sessionRoom(payload.sessionId)).disconnectSockets(true);
    }
    return true;
  }

  if (
    envelope.type === USER_DEACTIVATED_EVENT ||
    envelope.type === USER_PASSWORD_RESET_ISSUED_EVENT ||
    envelope.type === USER_PASSWORD_CHANGED_EVENT ||
    envelope.type === USER_SESSIONS_REVOKED_EVENT
  ) {
    if (typeof payload.userId === 'string') {
      const eventSec = Math.floor(Date.parse(envelope.ts) / 1000) || Math.floor(Date.now() / 1000);
      const isSoftReauth =
        envelope.type === USER_PASSWORD_CHANGED_EVENT ||
        (envelope.type === USER_SESSIONS_REVOKED_EVENT && payload.allowReauth === true);
      // Отзываем конкретные чужие сессии по sid (если переданы) — закрывает 1-секундное окно iat.
      if (Array.isArray(payload.revokedSessionIds)) {
        for (const sid of payload.revokedSessionIds) {
          if (typeof sid === 'string' && sid.length > 0) {
            localRevocations?.markSessionRevoked(sid);
            io.in(sessionRoom(sid)).disconnectSockets(true);
          }
        }
      }
      localRevocations?.markUserRevoked(payload.userId, isSoftReauth ? eventSec - 1 : eventSec + 5);
      const room = userRoom(payload.userId);
      if (envelope.type === USER_SESSIONS_REVOKED_EVENT && payload.allowReauth === true) {
        io.to(room).emit('auth:reauth', { reason: 'password_changed' });
      }
      io.in(room).disconnectSockets(true);
      // Если пользователь был в grace-окне без живых сокетов — немедленно гасим статус и Redis-ключ (#1844).
      if (!isSoftReauth) {
        onUserRevoked?.(payload.userId);
      }
    }
    if (DIRECTORY_BROADCAST.has(envelope.type)) {
      io.to(PRESENCE_ROOM).emit(envelope.type, toAnonymizedDirectoryBroadcast(envelope));
    }
    return true;
  }

  // SEC-18: смена прав роли отзывает access-токены в API и требует нового
  // WS-хендшейка со свежим токеном (старые комнаты сбрасываются).
  if (envelope.type === ROLE_ACCESS_CHANGED_EVENT) {
    const eventSec = Math.floor(Date.parse(envelope.ts) / 1000) || Math.floor(Date.now() / 1000);
    const userIds = Array.isArray(payload.userIds)
      ? payload.userIds.filter((id): id is string => typeof id === 'string')
      : [];
    for (const userId of new Set(userIds)) {
      localRevocations?.markUserRevoked(userId, eventSec);
      const room = userRoom(userId);
      io.to(room).emit('auth:reauth', { reason: 'role_access_changed' });
      io.in(room).disconnectSockets(true);
    }
    return true;
  }

  return false;
}
