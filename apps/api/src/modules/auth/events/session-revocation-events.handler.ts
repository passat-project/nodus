import { Injectable } from '@nestjs/common';
import { DIRECTORY_EVENTS, type DomainEvent, type DomainEventHandler } from '@nodus/contracts';

import { RevokedUsersStore } from '../revoked-users.store.js';

interface SessionRevocationPayload {
  userId?: string;
  sessionId?: string;
  allowReauth?: boolean;
  revokedSessionIds?: string[];
  clearAdminModeSessionId?: string;
  clearedAdminExpSec?: number;
}

/**
 * Критичный outbox-обработчик отзыва сессий (`USER_SESSION_REVOKED`, `USER_SESSIONS_REVOKED`, W1-04/W1-07):
 * гарантирует запись `revoked-sid:<sid>`, `admin-exp:<sid> = 0` (#2018) и `revoked-before:<userId>`
 * в Redis с ретраями `EventDispatcher` при временном сбое Redis и завершается до fanout в gateway.
 */
@Injectable()
export class SessionRevocationEventsHandler implements DomainEventHandler<SessionRevocationPayload> {
  static readonly eventTypes = [
    DIRECTORY_EVENTS.USER_SESSION_REVOKED,
    DIRECTORY_EVENTS.USER_SESSIONS_REVOKED,
  ] as const;
  /** Критичный обработчик: не снимается с повторов и блокирует ранний fanout (W1-07, W1-17). */
  static readonly critical = true;

  constructor(private readonly revokedUsers: RevokedUsersStore) {}

  async handle(event: DomainEvent<SessionRevocationPayload>): Promise<void> {
    const payload = event.payload ?? {};
    if (event.type === DIRECTORY_EVENTS.USER_SESSION_REVOKED) {
      if (typeof payload.sessionId === 'string' && payload.sessionId.length > 0) {
        await this.revokedUsers.revokeSession(payload.sessionId);
      }
      return;
    }

    if (event.type === DIRECTORY_EVENTS.USER_SESSIONS_REVOKED) {
      const revokedIds = Array.isArray(payload.revokedSessionIds)
        ? payload.revokedSessionIds.filter((id): id is string => typeof id === 'string')
        : [];
      for (const sid of new Set(revokedIds)) {
        await this.revokedUsers.revokeSession(sid);
      }
      if (
        typeof payload.clearAdminModeSessionId === 'string' &&
        payload.clearAdminModeSessionId.length > 0 &&
        typeof payload.clearedAdminExpSec === 'number' &&
        Number.isFinite(payload.clearedAdminExpSec) &&
        typeof this.revokedUsers.setAdminModeOffIfBefore === 'function'
      ) {
        // Условный сброс по прежнему `admExp`: запоздалый outbox никогда не затрёт
        // более новое повторное включение режима админа в той же сессии (#2018).
        await this.revokedUsers.setAdminModeOffIfBefore(
          payload.clearAdminModeSessionId,
          payload.clearedAdminExpSec,
        );
      }
      if (typeof payload.userId === 'string' && payload.userId.length > 0) {
        // При allowReauth=true чужие сессии уже отозваны по sid; -1 с сохраняет текущую сессию.
        const marginSeconds = payload.allowReauth === true ? -1 : 5;
        await this.revokedUsers.revoke(payload.userId, new Date(event.createdAt), {
          marginSeconds,
        });
      }
    }
  }
}
