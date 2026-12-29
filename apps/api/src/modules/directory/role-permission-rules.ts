import { isServerManagedPermission, Permission, SystemRole, type Role } from '@nodus/contracts';

/**
 * Правила прав ролей (#379, #2018, ADR-0034) — чистые функции без I/O: проверяются
 * unit-тестами, сервисы только собирают из них решения. Модель — Kubernetes
 * RBAC: `escalate` (нельзя выдать право, которого нет у тебя) и `bind`
 * (нельзя назначить роль с чужими правами).
 */

/** Права системной роли «Администратор» неизменяемы (Р4). */
export function isLockedRole(role: Pick<Role, 'code'>): boolean {
  return role.code === SystemRole.ADMIN;
}

/**
 * Системное право `core.admin` принадлежит исключительно системной роли
 * «Администратор» и не может выдаваться пользовательским ролям (в т.ч. при
 * копировании «Администратора», #1639).
 */
export function isAdminExclusivePermission(permission: Permission): boolean {
  return permission === Permission.CORE_ADMIN;
}

/**
 * Возвращает права из входного списка, управляемые строго серверным `.env`
 * (`ADMIN_SUPERVISION_EMAILS`, #2018) — их нельзя назначать ролям через UI/API.
 */
export function serverManagedPermissions(permissions: readonly string[]): Permission[] {
  return uniquePermissions(
    catalogPermissions(permissions.filter((permission) => isServerManagedPermission(permission))),
  );
}

/**
 * Операционные права, исключённые из дефолта системной роли «Администратор» (#1485, #1757),
 * которые владелец `core.admin` вправе делегировать пользовательским и профильным системным
 * ролям (`hr`, `office`). Права серверного надзора (`project.view_secret`,
 * `correspondence.view_confidential`) сюда НЕ входят (#2018) — они управляются только через `.env`.
 */
const ADMIN_DELEGABLE_PERMISSIONS: ReadonlySet<Permission> = new Set([
  Permission.ABSENCE_APPROVE,
  Permission.CORRESPONDENCE_REGISTER,
  Permission.PROJECT_CHANNEL_POST,
]);

/** Права из набора, которых у актора нет (порядок — входной). */
export function notHeld(
  actorPermissions: readonly string[],
  permissions: readonly Permission[],
): Permission[] {
  const isCoreAdmin = actorPermissions.includes(Permission.CORE_ADMIN);
  return permissions.filter(
    (permission) =>
      !actorPermissions.includes(permission) &&
      !(isCoreAdmin && ADMIN_DELEGABLE_PERMISSIONS.has(permission)),
  );
}

/** Разница наборов прав: что добавляется и что снимается. */
export function permissionsDiff(
  before: readonly Permission[],
  next: readonly Permission[],
): { added: Permission[]; removed: Permission[] } {
  const beforeSet = new Set(before);
  const nextSet = new Set(next);
  return {
    added: next.filter((permission) => !beforeSet.has(permission)),
    removed: before.filter((permission) => !nextSet.has(permission)),
  };
}

/** Без дублей, по алфавиту — порядок прав в ответе API (Р8). */
export function uniquePermissions(permissions: readonly Permission[]): Permission[] {
  return [...new Set(permissions)].sort();
}

const CATALOG: ReadonlySet<string> = new Set(Object.values(Permission));

/** Права из каталога: строки вне каталога отфильтрованы (ответ = схема, Р8). */
export function catalogPermissions(permissions: readonly string[]): Permission[] {
  return permissions.filter((permission): permission is Permission => CATALOG.has(permission));
}

/** Роли, добавившиеся относительно снимка «до» (bind #490 проверяет их одни). */
export function addedRoleIds(before: readonly string[], after: readonly string[]): string[] {
  const beforeSet = new Set(before);
  return after.filter((id) => !beforeSet.has(id));
}

/** Недостающие права актора для НАБОРА ролей (bind #490): объединение прав
 *  ролей минус права актора; без дублей, по алфавиту (стабильный details). */
export function rolesNotHeld(
  actorPermissions: readonly string[],
  permissionsByRole: readonly (readonly string[])[],
): Permission[] {
  const union = new Set<string>();
  for (const permissions of permissionsByRole) {
    for (const permission of permissions) union.add(permission);
  }
  return notHeld(actorPermissions, uniquePermissions(catalogPermissions([...union])));
}
