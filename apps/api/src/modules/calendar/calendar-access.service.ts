import { Inject, Injectable } from '@nestjs/common';
import {
  attributeFormSchema,
  RESTRICTED_RESOURCE_TYPE_ACCESS,
  Permission,
  resolveResourceTypeViewerAccess,
  resourceTypeAccessSchema,
  type AttributeForm,
  type AuthUser,
  type ResourceAccessActor,
  type ResourceTypeAccess,
  type ResourceTypeViewerAccess,
} from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import {
  ORG_STRUCTURE_READER,
  type OrgStructureReader,
} from '../../core/ports/org-structure.port.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../core/ports/role-membership.port.js';
import { USER_PROFILE_READER, type UserProfileReader } from '../../core/ports/user-profile.port.js';

/** Безопасный разбор JSONB-матрицы доступа типа ресурса (fail-closed при повреждении). */
export function parseResourceTypeAccess(raw: unknown): ResourceTypeAccess {
  const parsed = resourceTypeAccessSchema.safeParse(raw);
  return parsed.success ? parsed.data : RESTRICTED_RESOURCE_TYPE_ACCESS;
}

/** Безопасный разбор JSONB-формы бронирования типа ресурса. */
export function parseResourceTypeForm(raw: unknown): AttributeForm {
  const parsed = attributeFormSchema.safeParse(raw);
  return parsed.success ? parsed.data : { fields: [] };
}

/** Проверяет, имеет ли пользователь глобальное право управления всеми ресурсами. */
export function hasCalendarManageAll(user: AuthUser): boolean {
  return (
    user.permissions.includes(Permission.CALENDAR_MANAGE_ALL) ||
    user.permissions.includes(Permission.CORE_ADMIN)
  );
}

/** Проверяет, имеет ли пользователь право настройки типов ресурсов в Автоматизации. */
export function hasWorkflowManage(user: AuthUser): boolean {
  return (
    user.permissions.includes(Permission.WORKFLOW_MANAGE) ||
    user.permissions.includes(Permission.CORE_ADMIN)
  );
}

/**
 * Сервис расчёта прав доступа модуля `calendar` (#470, Р7):
 * - резолвит роли (`ROLE_MEMBERSHIP_READER`) и подразделение (`ORG_STRUCTURE_READER`) актёра;
 * - вычисляет per-type права `book` / `manageResources` единой функцией контракта;
 * - вычисляет список менеджеров типа для fallback-уведомлений о согласовании.
 */
@Injectable()
export class CalendarAccessService {
  constructor(
    @Inject(ROLE_MEMBERSHIP_READER) private readonly roles: RoleMembershipReader,
    @Inject(ORG_STRUCTURE_READER) private readonly org: OrgStructureReader,
    @Inject(USER_PROFILE_READER) private readonly users: UserProfileReader,
  ) {}

  /** Собирает контекст актёра для вычисления per-type прав доступа (цепочка управленческих отделов). */
  async resolveActor(user: AuthUser, tx?: TransactionClient): Promise<ResourceAccessActor> {
    const canManageAll = hasCalendarManageAll(user);
    if (canManageAll) {
      return {
        userId: user.id,
        departmentId: null,
        departmentIds: [],
        roleIds: [],
        canManageAll: true,
      };
    }
    const [roleIds, departmentIds] = await Promise.all([
      this.roles.effectiveRoleIds(user.id, tx),
      this.org.departmentAncestorIds(user.id, tx),
    ]);
    return {
      userId: user.id,
      departmentId: departmentIds[0] ?? null,
      departmentIds,
      roleIds,
      canManageAll: false,
    };
  }

  /** Вычисляет права зрителя на конкретный тип ресурса. */
  viewerFor(accessJson: unknown, actor: ResourceAccessActor): ResourceTypeViewerAccess {
    return resolveResourceTypeViewerAccess(parseResourceTypeAccess(accessJson), actor);
  }

  /**
   * Вычисляет активных пользователей из `access.manageResources` типа (Р8):
   * используется при отправке уведомления о согласовании, когда у ресурса нет `ownerUserId`.
   */
  async resolveApprovalManagerUserIds(
    accessJson: unknown,
    tx?: TransactionClient,
  ): Promise<string[]> {
    const access = parseResourceTypeAccess(accessJson);
    const rule = access.manageResources;
    if (rule.mode === 'all') {
      return this.users.listActiveIds(tx);
    }
    const [byRoles, byDepts, activeDirect] = await Promise.all([
      rule.roleIds.length > 0 && this.roles.memberIdsOfRoles
        ? this.roles.memberIdsOfRoles(rule.roleIds, tx)
        : Promise.resolve([]),
      rule.departmentIds.length > 0 && this.users.findIdsByDepartments
        ? this.users.findIdsByDepartments(rule.departmentIds, tx)
        : Promise.resolve([]),
      rule.userIds.length > 0
        ? this.users.filterActiveUserIds(rule.userIds, tx)
        : Promise.resolve([]),
    ]);
    return [...new Set([...byRoles, ...byDepts, ...activeDirect])];
  }

  /** Может ли актёр видеть скрытые детали (`hideDetails`) конкретной брони. */
  canSeeDetails(input: {
    actor: ResourceAccessActor;
    viewer: ResourceTypeViewerAccess;
    holderUserId: string;
    createdById: string;
    resourceOwnerId: string | null;
    linkedResourceOwnerId?: string | null;
  }): boolean {
    if (input.actor.canManageAll || input.viewer.canManageResources) return true;
    const uid = input.actor.userId;
    return (
      input.holderUserId === uid ||
      input.createdById === uid ||
      input.resourceOwnerId === uid ||
      input.linkedResourceOwnerId === uid
    );
  }

  /**
   * Может ли актёр утверждать/отклонять заявку (`decide`, Р7).
   * Если основной тип требует согласования (`requiresApproval !== false`), утверждать вправе
   * только `calendar.manage_all`, `manageResources` основного типа или `resourceOwnerId` основного
   * ресурса (`linkedResourceOwnerId` не может обходить ответственного за основной ресурс).
   * Если согласования требует только связанный тип (`requiresApproval === false && linkedRequiresApproval`),
   * право решения есть у `linkedResourceOwnerId` и `linkedViewer.canManageResources`.
   */
  canDecide(input: {
    actor: ResourceAccessActor;
    viewer: ResourceTypeViewerAccess;
    resourceOwnerId: string | null;
    linkedResourceOwnerId?: string | null;
    requiresApproval?: boolean;
    linkedRequiresApproval?: boolean;
    linkedViewer?: ResourceTypeViewerAccess | null;
  }): boolean {
    if (input.actor.canManageAll || input.viewer.canManageResources) return true;
    const uid = input.actor.userId;
    const mainNeeds = input.requiresApproval ?? true;
    if (mainNeeds) {
      return input.resourceOwnerId === uid;
    }
    if (input.linkedRequiresApproval) {
      return Boolean(input.linkedViewer?.canManageResources) || input.linkedResourceOwnerId === uid;
    }
    return input.resourceOwnerId === uid;
  }
}
