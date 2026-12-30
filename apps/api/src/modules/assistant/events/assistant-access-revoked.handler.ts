import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  DIRECTORY_EVENTS,
  Permission,
  type DomainEvent,
  type DomainEventHandler,
  type RoleAccessChangedPayload,
  type UserDeactivatedPayload,
} from '@nodus/contracts';

import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../../core/ports/role-membership.port.js';
import { AgentRunnerService } from '../agent/agent-runner.service.js';
import { AssistantContinuationService } from '../agent/continuation.service.js';
import { AssistantRepository } from '../assistant.repository.js';

type AccessRevocationPayload =
  | UserDeactivatedPayload
  | RoleAccessChangedPayload
  | { userId?: string; sessionId?: string; revokeSessions?: boolean; keepSessionId?: string };

/**
 * Критичный подписчик событий отзыва доступа для ИИ-ассистента (SEC-16):
 * - синхронно блокирует ранний fanout (через `critical = true`);
 * - отменяет строго в порядке `continuation → runner`, чтобы завершение прогона
 *   не пробуждало отложенное продолжение;
 * - закрывает SSE-каналы и переводит ожидающие `proposed`-карточки в `cancelled`.
 */
@Injectable()
export class AssistantAccessRevokedHandler implements DomainEventHandler<AccessRevocationPayload> {
  static readonly critical = true;

  static readonly eventTypes = [
    DIRECTORY_EVENTS.USER_DEACTIVATED,
    DIRECTORY_EVENTS.USER_DELETED,
    DIRECTORY_EVENTS.ROLE_ACCESS_CHANGED,
    DIRECTORY_EVENTS.USER_SESSIONS_REVOKED,
    DIRECTORY_EVENTS.USER_SESSION_REVOKED,
    DIRECTORY_EVENTS.USER_PASSWORD_RESET_ISSUED,
    DIRECTORY_EVENTS.USER_PASSWORD_CHANGED,
    DIRECTORY_EVENTS.USER_EMAIL_CHANGED,
  ] as const;

  constructor(
    private readonly runner: AgentRunnerService,
    private readonly continuation: AssistantContinuationService,
    @Inject(ROLE_MEMBERSHIP_READER) private readonly roles: RoleMembershipReader,
    @Optional() private readonly repo?: AssistantRepository,
  ) {}

  async handle(event: DomainEvent<AccessRevocationPayload>): Promise<void> {
    if (event.type === DIRECTORY_EVENTS.ROLE_ACCESS_CHANGED) {
      const { userIds } = event.payload as RoleAccessChangedPayload;
      const uniqueIds = [...new Set(userIds ?? [])].filter(Boolean);
      if (uniqueIds.length === 0) return;
      for (const userId of uniqueIds) {
        // Права роли изменились — активный прогон и отложенное продолжение
        // прерываются безусловно в порядке `continuation → runner`.
        await this.continuation.cancelByUser(userId);
        this.runner.cancelByUser(userId);
      }
      if (!this.repo) return;
      // Определяем лишившихся права `assistant.use` одним батчевым запросом (без N+1).
      const revokedUserIds = await this.resolveRevokedUsers(uniqueIds);
      if (revokedUserIds.length === 0) return;
      if (typeof this.repo.cancelProposedActionsByUsers === 'function') {
        await this.repo.cancelProposedActionsByUsers(revokedUserIds);
      } else {
        for (const userId of revokedUserIds) {
          await this.repo.cancelProposedActionsByUser(userId);
        }
      }
      return;
    }

    const payload = event.payload as {
      userId?: string;
      sessionId?: string;
      revokeSessions?: boolean;
      keepSessionId?: string;
    };
    if (
      event.type === DIRECTORY_EVENTS.USER_EMAIL_CHANGED &&
      (payload.revokeSessions !== true || Boolean(payload.keepSessionId))
    ) {
      return;
    }
    const userId = payload.userId;
    if (!userId) return;

    await this.continuation.cancelByUser(userId);
    this.runner.cancelByUser(userId);
    if (event.type !== DIRECTORY_EVENTS.USER_SESSION_REVOKED && this.repo) {
      await this.repo.cancelProposedActionsByUser(userId);
    }
  }

  /** Возвращает пользователей из списка, у которых больше нет права `assistant.use`. */
  private async resolveRevokedUsers(userIds: readonly string[]): Promise<string[]> {
    if (typeof this.roles.holdersOf === 'function') {
      const holders = await this.roles.holdersOf(Permission.ASSISTANT_USE, undefined, {
        fresh: true,
      });
      const activeHolderIds = new Set(holders.map((holder) => holder.id));
      return userIds.filter((id) => !activeHolderIds.has(id));
    }
    const revoked: string[] = [];
    for (const userId of userIds) {
      const permissions = await this.roles.effectivePermissions(userId, undefined, {
        fresh: true,
      });
      if (!permissions.includes(Permission.ASSISTANT_USE)) {
        revoked.push(userId);
      }
    }
    return revoked;
  }
}
