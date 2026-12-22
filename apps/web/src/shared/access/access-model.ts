import type { AccessModule, Role } from '@nodus/contracts';
import { Permission, SystemRole, ui, permissionsOfModule } from '@nodus/contracts';

import type { AccessMatrixCell, AccessMatrixRow } from './access-matrix.js';

/**
 * Чистая модель матрицы «право × роль» (#379, ADR-0034): строки — права
 * раздела из каталога контрактов, столбцы — роли портала, ячейка — флажок
 * с причиной недоступности. Без React и запросов: проверяется unit-тестами,
 * компонент только рисует.
 */

/** Строки вкладки раздела: id = право, порядок — каталога (ADR-0034).
 *  `hiddenPermissions` скрывает права выключенных фичефлагом модулей (I10). */
export function catalogRows(
  module: AccessModule,
  hiddenPermissions?: ReadonlySet<Permission>,
): AccessMatrixRow[] {
  return permissionsOfModule(module)
    .filter((entry) => !hiddenPermissions?.has(entry.permission))
    .map((entry) => ({
      id: entry.permission,
      label: entry.label,
      description: entry.description,
      group: entry.group,
    }));
}

/** Столбец неизменяем: права системной роли «Администратор» (Р4). */
export function isLockedRole(role: Pick<Role, 'code'>): boolean {
  return role.code === SystemRole.ADMIN;
}

/** Заблокированный столбец первым, остальные — в порядке сервера (Р8). */
export function orderColumns(roles: readonly Role[]): Role[] {
  return [...roles.filter(isLockedRole), ...roles.filter((role) => !isLockedRole(role))];
}

/**
 * Ячейка матрицы. Приоритет причин недоступности (§6.2 плана):
 * заблокирован (администратор) → только просмотр → чужое право (лишь для
 * неотмеченной ячейки: отзывать можно любое) → запрос в полёте.
 */
export function roleCell(input: {
  role: Role;
  permission: Permission;
  canManage: boolean;
  actorPermissions: readonly string[];
  pending: boolean;
}): AccessMatrixCell {
  const granted = input.role.permissions.includes(input.permission);
  if (isLockedRole(input.role)) {
    return { granted, disabled: true, hint: ui.access.lockedHint };
  }
  if (!input.canManage) {
    return { granted, disabled: true, hint: ui.access.readOnlyHint };
  }
  // Операционные права очередей кадров и канцелярии, делегируемые `core.admin` (#1485, #1757).
  const canDelegate =
    (input.permission === Permission.ABSENCE_APPROVE ||
      input.permission === Permission.CORRESPONDENCE_REGISTER) &&
    input.actorPermissions.includes(Permission.CORE_ADMIN);
  if (!granted && !input.actorPermissions.includes(input.permission) && !canDelegate) {
    return { granted, disabled: true, hint: ui.access.notHeldHint };
  }
  if (input.pending) {
    return { granted, disabled: true, pending: true };
  }
  return { granted, disabled: false };
}
