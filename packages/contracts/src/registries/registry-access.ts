import type {
  RegistryAccess,
  RegistryAccessRule,
  RegistryViewerAccess,
} from './registry.schemas.js';

/**
 * Контекст пользователя для расчёта прав на реестр (#636):
 * единая чистая функция для сервера, веба и моков (исключение patterns.md).
 */
export interface RegistryAccessActor {
  userId: string;
  departmentId: string | null;
  roleIds: readonly string[];
  canManage: boolean;
}

/** Проверяет, удовлетворяет ли пользователь одному правилу доступа реестра. */
export function matchesRegistryAccessRule(
  rule: RegistryAccessRule,
  actor: RegistryAccessActor,
): boolean {
  if (rule.mode === 'all') return true;
  if (rule.userIds.includes(actor.userId)) return true;
  if (actor.departmentId !== null && rule.departmentIds.includes(actor.departmentId)) {
    return true;
  }
  return actor.roleIds.some((roleId) => rule.roleIds.includes(roleId));
}

/**
 * Вычисляет эффективные права пользователя на реестр:
 * - настройщик (`canManage`, право `workflow.manage`) всегда видит и настраивает реестр;
 * - ручные операции со строками (`create`/`edit`/`delete`) требуют права на просмотр
 *   и соответствующего правила реестра (настройщик всегда имеет полный доступ).
 */
export function resolveRegistryViewerAccess(
  access: RegistryAccess,
  actor: RegistryAccessActor,
  opts?: { appendOnly?: boolean },
): RegistryViewerAccess {
  const canView = actor.canManage || matchesRegistryAccessRule(access.view, actor);
  const canCreate = canView && (actor.canManage || matchesRegistryAccessRule(access.create, actor));
  const canEdit = canView && (actor.canManage || matchesRegistryAccessRule(access.edit, actor));
  const canDelete =
    canView &&
    !opts?.appendOnly &&
    (actor.canManage || matchesRegistryAccessRule(access.delete, actor));
  const canAnnul =
    canView &&
    (actor.canManage ||
      (access.annul !== undefined && matchesRegistryAccessRule(access.annul, actor)));
  return {
    canView,
    canCreate,
    canEdit,
    canDelete,
    canAnnul,
    canManage: actor.canManage,
  };
}
