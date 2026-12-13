import { z } from 'zod';

/** Лимиты списков субъектов в правилах доступа типа ресурса (#470). */
export const RESOURCE_ACCESS_LIMITS = {
  maxAccessTargets: 200,
} as const;

/** Правило доступа к операции типа ресурса: все сотрудники либо выбранные роли/отделы/люди. */
export const resourceAccessRuleSchema = z
  .object({
    mode: z.enum(['all', 'restricted']),
    roleIds: z.array(z.uuid()).max(RESOURCE_ACCESS_LIMITS.maxAccessTargets).default([]),
    departmentIds: z.array(z.uuid()).max(RESOURCE_ACCESS_LIMITS.maxAccessTargets).default([]),
    userIds: z.array(z.uuid()).max(RESOURCE_ACCESS_LIMITS.maxAccessTargets).default([]),
  })
  .strict();
export type ResourceAccessRule = z.infer<typeof resourceAccessRuleSchema>;

/** Матрица прав типа ресурса: кто может бронировать (`book`) и кто наполняет ресурсы (`manageResources`). */
export const resourceTypeAccessSchema = z
  .object({
    book: resourceAccessRuleSchema,
    manageResources: resourceAccessRuleSchema,
  })
  .strict();
export type ResourceTypeAccess = z.infer<typeof resourceTypeAccessSchema>;

/** Закрытое правило по умолчанию (никому, кроме `calendar.manage_all`). */
export const EMPTY_RESOURCE_ACCESS_RULE: ResourceAccessRule = {
  mode: 'restricted',
  roleIds: [],
  departmentIds: [],
  userIds: [],
};

/** Открытое правило («Все сотрудники»). */
export const ALL_RESOURCE_ACCESS_RULE: ResourceAccessRule = {
  mode: 'all',
  roleIds: [],
  departmentIds: [],
  userIds: [],
};

/** Права нового типа ресурса по умолчанию: бронируют все, наполняют выбранные роли/люди или `calendar.manage_all`. */
export const DEFAULT_RESOURCE_TYPE_ACCESS: ResourceTypeAccess = {
  book: ALL_RESOURCE_ACCESS_RULE,
  manageResources: EMPTY_RESOURCE_ACCESS_RULE,
};

/** Fail-closed fallback при повреждённом JSONB доступа в БД. */
export const RESTRICTED_RESOURCE_TYPE_ACCESS: ResourceTypeAccess = {
  book: EMPTY_RESOURCE_ACCESS_RULE,
  manageResources: EMPTY_RESOURCE_ACCESS_RULE,
};

/** Вычисленные права текущего сотрудника на тип ресурса. */
export const resourceTypeViewerAccessSchema = z
  .object({
    canBook: z.boolean(),
    canManageResources: z.boolean(),
  })
  .strict();
export type ResourceTypeViewerAccess = z.infer<typeof resourceTypeViewerAccessSchema>;

/** Контекст актёра для расчёта прав на тип ресурса (единый для API, web и MSW). */
export interface ResourceAccessActor {
  userId: string;
  departmentId: string | null;
  /** Цепочка активных управленческих подразделений сотрудника (сам отдел + предки). */
  departmentIds?: readonly string[];
  roleIds: readonly string[];
  /** Глобальное право `calendar.manage_all`. */
  canManageAll: boolean;
}

/** Проверяет, подходит ли сотрудник под одно правило доступа типа ресурса. */
export function matchesResourceAccessRule(
  rule: ResourceAccessRule,
  actor: ResourceAccessActor,
): boolean {
  if (rule.mode === 'all') return true;
  if (rule.userIds.includes(actor.userId)) return true;
  if (actor.departmentIds && actor.departmentIds.length > 0) {
    if (actor.departmentIds.some((deptId) => rule.departmentIds.includes(deptId))) {
      return true;
    }
  } else if (actor.departmentId !== null && rule.departmentIds.includes(actor.departmentId)) {
    return true;
  }
  return actor.roleIds.some((roleId) => rule.roleIds.includes(roleId));
}

/**
 * Вычисляет права пользователя на тип ресурса (#470, Р7):
 * - держатель `calendar.manage_all` всегда может бронировать и наполнять ресурсы любого типа;
 * - остальные получают `canBook` и `canManageResources` строго по правилам типа.
 */
export function resolveResourceTypeViewerAccess(
  access: ResourceTypeAccess,
  actor: ResourceAccessActor,
): ResourceTypeViewerAccess {
  return {
    canBook: actor.canManageAll || matchesResourceAccessRule(access.book, actor),
    canManageResources:
      actor.canManageAll || matchesResourceAccessRule(access.manageResources, actor),
  };
}
