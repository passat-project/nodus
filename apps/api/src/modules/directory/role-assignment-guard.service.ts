import { Inject, Injectable } from '@nestjs/common';
import { ErrorCode, SystemRole, type AuthUser } from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../core/ports/role-membership.port.js';
import { addedRoleIds, rolesNotHeld, serverManagedPermissions } from './role-permission-rules.js';
import { RolesRepository } from './roles.repository.js';

/**
 * bind-правило назначения ролей (#490, ADR-0034 «Дополнение» п. 6, модель
 * Kubernetes RBAC): у актора должны быть все права каждой ДОБАВЛЯЕМОЙ роли —
 * явной (`roleIds` в `POST/PATCH /directory/users`) или неявной (роль,
 * привязанная к подразделению сотрудника и его предкам: перевод сотрудника
 * и перенос подразделения). Отзыв ролей правами не ограничен. Отказ — 403
 * `ROLE_PERMISSION_NOT_HELD` (`details.permissions` — недостающие) внутри
 * транзакции вызователя: уже применённая мутация откатывается целиком.
 */
@Injectable()
export class RoleAssignmentGuard {
  constructor(
    private readonly roles: RolesRepository,
    @Inject(ROLE_MEMBERSHIP_READER) private readonly membership: RoleMembershipReader,
  ) {}

  /** Эффективные роли целевого сотрудника сейчас (снимок «до» для bind-проверки;
   *  `bypassSecurityContext: true`, чтобы читать реальный БД-состав цели, #2018). */
  effectiveRoleIds(
    userId: string,
    tx: TransactionClient,
    opts?: { includeInactive?: boolean },
  ): Promise<string[]> {
    return this.membership.effectiveRoleIds(userId, tx, {
      ...(opts ?? {}),
      bypassSecurityContext: true,
    });
  }

  /** Снимок эффективных ролей сотрудников до мутации (перенос подразделения). */
  async snapshotEffectiveRoles(
    userIds: readonly string[],
    tx: TransactionClient,
    opts?: { includeInactive?: boolean },
  ): Promise<Map<string, string[]>> {
    const byUser = new Map<string, string[]>();
    for (const userId of userIds) {
      byUser.set(userId, await this.effectiveRoleIds(userId, tx, opts));
    }
    return byUser;
  }

  /** Роли одного сотрудника, добавившиеся относительно снимка «до», — только
   *  из прав актора. Вызывается ПОСЛЕ мутации: расчёт «после» делает порт. */
  async assertEffectiveRolesHeld(
    actor: AuthUser,
    userId: string,
    beforeRoleIds: readonly string[],
    tx: TransactionClient,
    opts?: { includeInactive?: boolean },
  ): Promise<void> {
    const after = await this.effectiveRoleIds(userId, tx, opts);
    await this.assertRolesHeld(actor, addedRoleIds(beforeRoleIds, after), tx);
  }

  /** То же для группы затронутых сотрудников (перенос подразделения — всё
   *  поддерево): запрещены роли, добавившиеся любому из них. */
  async assertNoEscalationForUsers(
    actor: AuthUser,
    userIds: readonly string[],
    beforeByIds: ReadonlyMap<string, string[]>,
    tx: TransactionClient,
    opts?: { includeInactive?: boolean },
  ): Promise<void> {
    const added = new Set<string>();
    for (const userId of userIds) {
      const after = await this.effectiveRoleIds(userId, tx, opts);
      for (const roleId of addedRoleIds(beforeByIds.get(userId) ?? [], after)) {
        added.add(roleId);
      }
    }
    await this.assertRolesHeld(actor, [...added], tx);
  }

  /** Берёт `FOR UPDATE` на строке системной роли `admin` по единому порядку замков DAG (W9-06). */
  lockAdminRole(tx: TransactionClient): Promise<string | null> {
    return this.roles.lockByCodeForUpdate(SystemRole.ADMIN, tx);
  }

  /** Актуальные права актора из БД внутри транзакции (fail-closed, без отката к JWT, #1639). */
  async liveActorPermissions(actor: AuthUser, tx: TransactionClient): Promise<readonly string[]> {
    const live = await this.membership.effectivePermissions(actor.id, tx);
    if (!Array.isArray(live)) {
      throw DomainException.forbidden('Unable to verify actor permissions');
    }
    return live;
  }

  /** bind: каждая добавляемая роль — только из прав, которые есть у актора в БД. */
  private async assertRolesHeld(
    actor: AuthUser,
    roleIds: readonly string[],
    tx: TransactionClient,
  ): Promise<void> {
    if (roleIds.length === 0) return;
    // Единая первая точка замка на всех bind-путях — строка admin (#490):
    // updateUser/deactivateUser лочат её первой, глобальный порядок замков
    // однороден — параллельные назначения и правки состава не взаимоблокируются.
    await this.roles.lockByCodeForUpdate(SystemRole.ADMIN, tx);
    // Замок строк добавляемых ролей (#490, TOCTOU): права читаются ПОД замком —
    // параллельное расширение роли либо коммитится до нас (и bind честно ловит
    // 403 по новым правам), либо после нас, и ответственность за него несёт
    // прошедший свой bind тот, кто расширял. Сортировка — детерминированный
    // порядок замков: два параллельных назначения друг с другом не конфликтуют.
    for (const roleId of [...roleIds].sort()) {
      await this.roles.lockForUpdate(roleId, tx);
    }
    const actorPermissions = await this.liveActorPermissions(actor, tx);
    const permissionsByRole = await this.roles.permissionsByIds([...roleIds], tx);
    const addedPermissions = roleIds.flatMap((roleId) => permissionsByRole.get(roleId) ?? []);
    // Права серверного надзора запрещено назначать через роли в БД (#2018, до rolesNotHeld).
    const serverManaged = serverManagedPermissions(addedPermissions);
    if (serverManaged.length > 0) {
      throw new DomainException(
        ErrorCode.ROLE_PERMISSION_SERVER_MANAGED,
        'Role contains server-managed permissions',
        { permissions: serverManaged },
      );
    }
    const missing = rolesNotHeld(
      actorPermissions,
      roleIds.map((roleId) => permissionsByRole.get(roleId) ?? []),
    );
    if (missing.length > 0) {
      throw new DomainException(
        ErrorCode.ROLE_PERMISSION_NOT_HELD,
        'Permissions are not held by actor',
        { permissions: missing },
      );
    }
  }
}
