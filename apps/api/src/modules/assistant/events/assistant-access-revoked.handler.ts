import { Inject, Injectable } from '@nestjs/common';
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

/**
 * Подписчик событий деактивации и смены прав для ИИ-ассистента (SEC-16):
 * немедленно прерывает активные прогоны (включая SSE и внешние MCP-вызовы) и
 * снимает отложенные продолжения `pendingResumes`, если сотрудник уволен или
 * лишился права `assistant.use`.
 */
@Injectable()
export class AssistantAccessRevokedHandler implements DomainEventHandler<
  UserDeactivatedPayload | RoleAccessChangedPayload
> {
  static readonly eventTypes = [
    DIRECTORY_EVENTS.USER_DEACTIVATED,
    DIRECTORY_EVENTS.ROLE_ACCESS_CHANGED,
  ] as const;

  constructor(
    private readonly runner: AgentRunnerService,
    private readonly continuation: AssistantContinuationService,
    @Inject(ROLE_MEMBERSHIP_READER) private readonly roles: RoleMembershipReader,
  ) {}

  async handle(
    event: DomainEvent<UserDeactivatedPayload | RoleAccessChangedPayload>,
  ): Promise<void> {
    if (event.type === DIRECTORY_EVENTS.USER_DEACTIVATED) {
      const { userId } = event.payload as UserDeactivatedPayload;
      if (!userId) return;
      this.runner.cancelByUser(userId);
      await this.continuation.cancelByUser(userId);
      return;
    }
    if (event.type === DIRECTORY_EVENTS.ROLE_ACCESS_CHANGED) {
      const { userIds } = event.payload as RoleAccessChangedPayload;
      for (const userId of new Set(userIds ?? [])) {
        if (!userId) continue;
        const permissions = await this.roles.effectivePermissions(userId);
        if (!permissions.includes(Permission.ASSISTANT_USE)) {
          this.runner.cancelByUser(userId);
          await this.continuation.cancelByUser(userId);
        }
      }
    }
  }
}
