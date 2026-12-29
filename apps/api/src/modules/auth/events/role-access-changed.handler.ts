import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  DIRECTORY_EVENTS,
  SystemRole,
  type DomainEvent,
  type DomainEventHandler,
  type RoleAccessChangedPayload,
} from '@nodus/contracts';

import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../../core/ports/role-membership.port.js';
import { AuthRepository } from '../auth.repository.js';
import { RevokedUsersStore } from '../revoked-users.store.js';

/**
 * Подписчик `directory.role.access_changed` (#866, AUD-002, #2018): смена состава
 * роли или её набора прав обесценивает ранее выданные access-токены всех
 * затронутых пользователей и сбрасывает `sessions.admin_elevated_until` у тех,
 * кто потерял роль `admin`.
 */
@Injectable()
export class RoleAccessChangedHandler implements DomainEventHandler<RoleAccessChangedPayload> {
  static readonly eventType = DIRECTORY_EVENTS.ROLE_ACCESS_CHANGED;
  /** Критичный обработчик отзыва прав: не уходит в poison-pill и завершается до fanout (W1-07, W1-17). */
  static readonly critical = true;

  constructor(
    private readonly revokedUsers: RevokedUsersStore,
    @Optional() private readonly authRepository?: AuthRepository,
    @Optional() @Inject(ROLE_MEMBERSHIP_READER) private readonly membership?: RoleMembershipReader,
  ) {}

  async handle(event: DomainEvent<RoleAccessChangedPayload>): Promise<void> {
    const at = new Date(event.createdAt);
    const userIds = [...new Set(event.payload?.userIds ?? [])].filter(Boolean);
    for (const userId of userIds) {
      // marginSeconds: 0 закрывает 1-секундное окно обхода и убирает 5-секундный шторм (W1-03).
      await this.revokedUsers.revoke(userId, at, { marginSeconds: 0 });
    }
    // Потерять роль `admin` можно только при изменении состава роли `admin` (`reason === 'membership'`):
    // 1 проверка `roleRefs` до цикла экономит 2×N SQL-запросов при правке обычных ролей (#2018).
    if (
      !this.authRepository ||
      !this.membership ||
      event.payload?.reason !== 'membership' ||
      !event.payload?.roleId ||
      userIds.length === 0
    ) {
      return;
    }
    const refs =
      typeof this.membership.roleRefs === 'function'
        ? await this.membership.roleRefs([event.payload.roleId])
        : [];
    if (!refs.some((role) => role.code === SystemRole.ADMIN)) return;
    for (const userId of userIds) {
      await this.clearAdminSessionsIfRoleLost(userId);
    }
  }

  /** Сбрасывает `admin_elevated_until` и кэш `admin-exp`, если пользователь потерял роль `admin` (#2018). */
  private async clearAdminSessionsIfRoleLost(userId: string): Promise<void> {
    if (!this.authRepository || !this.membership) return;
    const roles = await this.membership.effectiveRoles(userId, undefined, {
      fresh: true,
      bypassSecurityContext: true,
    });
    if (roles.some((role) => role.code === SystemRole.ADMIN)) return;
    const clearedSids = await this.authRepository.clearUserAdminElevatedUntil(userId);
    for (const sid of clearedSids) {
      await this.revokedUsers.setAdminModeOff(sid);
    }
  }
}
