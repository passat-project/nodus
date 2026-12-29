import { Inject, Injectable } from '@nestjs/common';
import { SERVER_MANAGED_PERMISSIONS, SystemRole } from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../core/ports/role-membership.port.js';
import { AuthRepository, type AuthIdentity } from './auth.repository.js';

/** Опции загрузки прав пользователя с учётом «Режима администратора» (#2018). */
export interface IdentityLoadOptions {
  /** Включён ли «Режим администратора» для текущей сессии (по умолчанию `false`). */
  adminMode?: boolean;
  /** Включён ли серверный надзор (`ADMIN_SUPERVISION_EMAILS`) при активном режиме админа. */
  supervision?: boolean;
}

/** Расширенная идентичность с флагом наличия роли `admin` в БД (#2018). */
export interface LoadedAuthIdentity extends AuthIdentity {
  /** Есть ли у сотрудника назначенная в БД роль `admin` (для пункта меню «Режим администратора»). */
  canElevateAdmin: boolean;
}

/**
 * Единственный источник прав для входа, refresh, `/auth/me` и переключения режима
 * администратора (#379, #2018, ADR-0034 п. 4): профиль из `AuthRepository` + права
 * из `ROLE_MEMBERSHIP_READER` строго с `{ fresh: true, bypassSecurityContext: true }`.
 *
 * Вне режима администратора (`adminMode !== true`) права роли `admin` исключаются
 * (с фолбэком на права `employee`, если других ролей нет). Права серверного надзора
 * (`SERVER_MANAGED_PERMISSIONS`) добавляются в памяти только при `adminMode && supervision`.
 */
@Injectable()
export class IdentityLoader {
  constructor(
    private readonly authRepository: AuthRepository,
    @Inject(ROLE_MEMBERSHIP_READER) private readonly membership: RoleMembershipReader,
  ) {}

  async load(
    userId: string,
    tx?: TransactionClient,
    options?: IdentityLoadOptions,
  ): Promise<LoadedAuthIdentity | null> {
    const profile = await this.authRepository.findProfileById(userId, tx);
    if (!profile) return null;
    const adminMode = options?.adminMode === true;
    const supervision = adminMode && options?.supervision === true;

    const [roles, basePermissions] = await Promise.all([
      typeof this.membership.effectiveRoles === 'function'
        ? this.membership.effectiveRoles(userId, tx, {
            fresh: true,
            bypassSecurityContext: true,
          })
        : Promise.resolve([]),
      this.membership.effectivePermissions(userId, tx, {
        fresh: true,
        bypassSecurityContext: true,
        excludeAdmin: !adminMode,
      }),
    ]);

    const canElevateAdmin = roles.some((role) => role.code === SystemRole.ADMIN);
    const permissions = supervision
      ? [...new Set<string>([...basePermissions, ...SERVER_MANAGED_PERMISSIONS])].sort()
      : [...basePermissions];

    return {
      ...profile,
      permissions,
      canElevateAdmin,
    };
  }
}
