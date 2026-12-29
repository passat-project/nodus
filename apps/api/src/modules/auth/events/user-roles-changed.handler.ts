import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  DIRECTORY_EVENTS,
  SystemRole,
  type DomainEvent,
  type DomainEventHandler,
} from '@nodus/contracts';

import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../../core/ports/role-membership.port.js';
import { AuthRepository } from '../auth.repository.js';
import { RevokedUsersStore } from '../revoked-users.store.js';

interface UserUpdatedPayload {
  userId: string;
  changedFields?: string[];
}

/** Поля карточки сотрудника, меняющие его действующие роли: прямой набор
 *  ролей и подразделение (от него действуют роли подразделения и предков). */
const ACCESS_CHANGING_FIELDS = new Set(['roleIds', 'departmentId']);

/**
 * Подписчик `directory.user.updated` (#866, AUD-002, #2018): смена ролей или
 * подразделения сотрудника карточкой обесценивает его access-токены и сбрасывает
 * `sessions.admin_elevated_until`, если пользователь потерял роль `admin`.
 */
@Injectable()
export class UserRolesChangedHandler implements DomainEventHandler<UserUpdatedPayload> {
  static readonly eventType = DIRECTORY_EVENTS.USER_UPDATED;
  /** Критичный обработчик смены ролей/отдела: не уходит в poison-pill (W1-17). */
  static readonly critical = true;

  constructor(
    private readonly revokedUsers: RevokedUsersStore,
    @Optional() private readonly authRepository?: AuthRepository,
    @Optional() @Inject(ROLE_MEMBERSHIP_READER) private readonly membership?: RoleMembershipReader,
  ) {}

  async handle(event: DomainEvent<UserUpdatedPayload>): Promise<void> {
    const { userId, changedFields } = event.payload ?? {};
    if (!userId || !changedFields?.some((field) => ACCESS_CHANGING_FIELDS.has(field))) return;
    // marginSeconds: 0 закрывает 1-секундное окно обхода и убирает 5-секундный шторм (W1-03).
    await this.revokedUsers.revoke(userId, new Date(event.createdAt), { marginSeconds: 0 });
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
