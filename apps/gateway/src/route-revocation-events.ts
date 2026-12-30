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

/** Смена рабочей почты (логина) администратором (#2043): у активного сотрудника
 *  (`revokeSessions: true`) все сокеты рвутся с `auth:revoked`, чтобы сразу вошёл под новым логином. */
export const USER_EMAIL_CHANGED_EVENT = DIRECTORY_EVENTS.USER_EMAIL_CHANGED;

/** Массовый отзыв сессий (`logout-all` / смена пароля в профиле, SEC-06). */
export const USER_SESSIONS_REVOKED_EVENT = DIRECTORY_EVENTS.USER_SESSIONS_REVOKED;

/** Отзыв одиночной сессии (`logout` / `DELETE /auth/sessions/:id`, W1-04). */
export const USER_SESSION_REVOKED_EVENT = DIRECTORY_EVENTS.USER_SESSION_REVOKED;

/** Смена прав или состава роли (SEC-18): клиенты обязаны перепройти хендшейк со свежим JWT. */
export const ROLE_ACCESS_CHANGED_EVENT = DIRECTORY_EVENTS.ROLE_ACCESS_CHANGED;

/** Жёсткий отзыв доступа: клиент обязан локально выйти без попытки refresh. */
export const AUTH_REVOKED_EVENT = 'auth:revoked';

/** Причина жёсткого отзыва для клиентского `auth:revoked`. */
function hardRevokedReason(envelopeType: string): string {
  if (envelopeType === USER_DEACTIVATED_EVENT) return 'user_deactivated';
  if (envelopeType === USER_PASSWORD_RESET_ISSUED_EVENT) return 'password_reset';
  if (envelopeType === USER_PASSWORD_CHANGED_EVENT) return 'password_changed';
  if (envelopeType === USER_EMAIL_CHANGED_EVENT) return 'email_changed';
  if (envelopeType === USER_SESSIONS_REVOKED_EVENT) return 'sessions_revoked';
  return 'access_revoked';
}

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
      const room = sessionRoom(payload.sessionId);
      localRevocations?.markSessionRevoked(payload.sessionId);
      io.to(room).emit(AUTH_REVOKED_EVENT, { reason: 'session_revoked' });
      io.in(room).disconnectSockets(true);
    }
    return true;
  }

  if (envelope.type === USER_EMAIL_CHANGED_EVENT) {
    if (payload.revokeSessions === true && typeof payload.userId === 'string') {
      const eventSec = Math.floor(Date.parse(envelope.ts) / 1000) || Math.floor(Date.now() / 1000);
      if (typeof payload.keepSessionId === 'string' && payload.keepSessionId.length > 0) {
        // Смена собственного логина: чужие сессии (если есть) рвёт `USER_SESSIONS_REVOKED`,
        // а текущая сессия получает мягкий `auth:reauth` для перевыпуска JWT с новым email;
        // `eventSec - 1` синхронизирован с `marginSeconds: -1`, чтобы свежий JWT в ту же секунду не отклонялся.
        localRevocations?.markUserRevoked(payload.userId, eventSec - 1);
        const sidRoom = sessionRoom(payload.keepSessionId);
        io.to(sidRoom).emit('auth:reauth', { reason: 'email_changed' });
        io.in(sidRoom).disconnectSockets(true);
      } else {
        localRevocations?.markUserRevoked(payload.userId, eventSec + 5);
        const room = userRoom(payload.userId);
        io.to(room).emit(AUTH_REVOKED_EVENT, { reason: hardRevokedReason(envelope.type) });
        io.in(room).disconnectSockets(true);
        onUserRevoked?.(payload.userId);
      }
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
            const sidRoom = sessionRoom(sid);
            localRevocations?.markSessionRevoked(sid);
            io.to(sidRoom).emit(AUTH_REVOKED_EVENT, { reason: 'session_revoked' });
            io.in(sidRoom).disconnectSockets(true);
          }
        }
      }
      localRevocations?.markUserRevoked(payload.userId, isSoftReauth ? eventSec - 1 : eventSec + 5);
      const room = userRoom(payload.userId);
      const allowReauthSessions =
        envelope.type === USER_SESSIONS_REVOKED_EVENT && payload.allowReauth === true;
      if (allowReauthSessions) {
        io.to(room).emit('auth:reauth', { reason: 'password_changed' });
      } else {
        io.to(room).emit(AUTH_REVOKED_EVENT, { reason: hardRevokedReason(envelope.type) });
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
