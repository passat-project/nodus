import {
  ErrorCode,
  LIST_SYSTEM_FIELDS_BY_ENTITY,
  Permission,
  ancestorKindIdOfKey,
  customFieldIdOfKey,
  indicatorIdOfKey,
  type CreateListExportBody,
} from '@nodus/contracts';

import { DomainException } from '../../core/errors/domain-exception.js';
import { isSupervisionEmailEnv } from '../../core/http/admin-supervision-emails.js';
import type { RoleMembershipReader } from '../../core/ports/role-membership.port.js';
import type { UserProfileReader } from '../../core/ports/user-profile.port.js';

/** Удаляет дубликаты колонок по ключу `field`, защищая от OOM-множителя (SEC-15). */
export function dedupeExportColumns(
  columns: CreateListExportBody['columns'],
): CreateListExportBody['columns'] {
  const seen = new Set<string>();
  return columns.filter((col) => {
    if (seen.has(col.field)) return false;
    seen.add(col.field);
    return true;
  });
}

/** Проверяет применимость и уникальность колонок экспорта сущности (SEC-15, #435). */
export function assertExportColumns(body: CreateListExportBody): void {
  const system = LIST_SYSTEM_FIELDS_BY_ENTITY[body.entity] as readonly string[];
  const seen = new Set<string>();
  for (const column of body.columns) {
    if (seen.has(column.field)) {
      throw new DomainException(ErrorCode.LIST_EXPORT_COLUMN_INVALID, 'Duplicate export column', {
        field: column.field,
      });
    }
    seen.add(column.field);
    const isFolderExtra =
      body.entity === 'folder' &&
      (indicatorIdOfKey(column.field) !== null || ancestorKindIdOfKey(column.field) !== null);
    if (
      customFieldIdOfKey(column.field) === null &&
      !isFolderExtra &&
      !system.includes(column.field)
    ) {
      throw new DomainException(
        ErrorCode.LIST_EXPORT_COLUMN_INVALID,
        'Export column is not applicable to this entity',
        { field: column.field },
      );
    }
  }
  // Вычисляемое поле `awaiting` задач не поддерживает серверную сортировку (#2018).
  if (body.entity === 'task' && body.sort.some((s) => s.field === 'awaiting')) {
    throw new DomainException(
      ErrorCode.LIST_FIELD_INVALID,
      'Field "awaiting" does not support sorting',
      { field: 'awaiting' },
      422,
    );
  }
}

/** Привилегированные права режима администратора и серверного надзора в снимке выгрузки (#2018). */
const PRIVILEGED_EXPORT_PERMISSIONS: readonly Permission[] = [
  Permission.CORE_ADMIN,
  Permission.PROJECT_VIEW_SECRET,
  Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL,
];

/**
 * Проверяет, что текущие права запроса покрывают все привилегированные права
 * (`core.admin`, `project.view_secret`, `correspondence.view_confidential`),
 * под которыми была заказана выгрузка CSV (#2018). Защищает от скачивания
 * привилегированного экспорта после выхода из режима администратора или снятия роли.
 */
export function hasRequiredExportPermissions(
  actorJson: unknown,
  currentPermissions: readonly string[],
): boolean {
  const queuedPerms = Array.isArray(actorJson) ? (actorJson as string[]) : [];
  if (queuedPerms.length === 0) return true;
  const currentSet = new Set(currentPermissions);
  for (const perm of PRIVILEGED_EXPORT_PERMISSIONS) {
    if (queuedPerms.includes(perm) && !currentSet.has(perm)) return false;
  }
  return true;
}

/**
 * Вычисляет свежие права автора фонового экспорта (#2018):
 * - включает роль `admin` только если экспорт ставился в режиме админа И на момент
 *   старта воркера у пользователя всё ещё есть активное окно `admin_elevated_until > now`;
 * - сохраняет права серверного надзора (`project.view_secret`, `correspondence.view_confidential`)
 *   ТОЛЬКО при активном окне админа, актуальной роли `admin` (`fresh.includes(CORE_ADMIN)`)
 *   и актуальном email в `ADMIN_SUPERVISION_EMAILS` (fail-closed).
 */
export async function resolveQueuedExportPermissions(
  roles: RoleMembershipReader | undefined,
  userId: string,
  actorJson: unknown,
  profiles?: Pick<UserProfileReader, 'findEmailById' | 'hasActiveAdminMode'>,
): Promise<string[]> {
  const queuedPerms = Array.isArray(actorJson) ? (actorJson as string[]) : [];
  if (!roles) return queuedPerms;
  const wasAdminMode = queuedPerms.includes(Permission.CORE_ADMIN);
  const adminStillActive =
    wasAdminMode &&
    (profiles && typeof profiles.hasActiveAdminMode === 'function'
      ? await profiles.hasActiveAdminMode(userId)
      : false);
  const fresh = await roles.effectivePermissions(userId, undefined, {
    fresh: true,
    excludeAdmin: !adminStillActive,
  });
  const queuedSet = new Set(queuedPerms);
  const hasQueuedSupervision =
    queuedSet.has(Permission.PROJECT_VIEW_SECRET) ||
    queuedSet.has(Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL);
  let allowSupervision = false;
  if (adminStillActive && hasQueuedSupervision && fresh.includes(Permission.CORE_ADMIN)) {
    const email =
      profiles && typeof profiles.findEmailById === 'function'
        ? await profiles.findEmailById(userId)
        : null;
    allowSupervision = isSupervisionEmailEnv(email);
  }
  const preservedSupervision = allowSupervision
    ? [Permission.PROJECT_VIEW_SECRET, Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL].filter((perm) =>
        queuedSet.has(perm),
      )
    : [];
  return [...new Set<string>([...fresh, ...preservedSupervision])];
}
