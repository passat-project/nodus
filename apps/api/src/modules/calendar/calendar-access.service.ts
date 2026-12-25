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
  return user.permissions.includes(Permission.CALENDAR_MANAGE_ALL);
}

/** Проверяет, имеет ли пользователь право настройки типов ресурсов в Автоматизации. */
export function hasWorkflowManage(user: AuthUser): boolean {
  return user.permissions.includes(Permission.WORKFLOW_MANAGE);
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

  /** Возвращает только активных пользователей из переданного набора ID. */
  async filterActiveUserIds(userIds: readonly string[], tx?: TransactionClient): Promise<string[]> {
    const unique = [...new Set(userIds)];
    if (unique.length === 0) return [];
    return this.users.filterActiveUserIds(unique, tx);
  }

  /** Возвращает ID активных держателей глобального права `calendar.manage_all`. */
  async resolveManageAllUserIds(tx?: TransactionClient): Promise<string[]> {
    if (typeof this.roles.holdersOf !== 'function') return [];
    const holders = await this.roles.holdersOf(Permission.CALENDAR_MANAGE_ALL, tx);
    return [...new Set(holders.map((h) => h.id))];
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
   * Вычисляет видимость приватных деталей строки бронирования (`hideDetails`):
   * для дочерней брони (водителя) проверка идёт по родительской броне,
   * чтобы менеджер дочернего типа без прав на родительский тип не видел чужие детали.
   */
  canSeeRowDetails(input: {
    actor: ResourceAccessActor;
    row: {
      status?: string;
      holderUserId: string;
      createdById: string;
      resource: { ownerUserId: string | null; type: { accessJson: unknown } };
      linkedParentBooking?: {
        holderUserId: string;
        createdById: string;
        resource: { ownerUserId: string | null; type: { accessJson: unknown } };
      } | null;
    };
    activeChildOwnerId?: string | null;
  }): boolean {
    const parent = input.row.linkedParentBooking;
    if (parent) {
      // Отстранённый/отклонённый владелец дочернего ресурса теряет доступ к приватным деталям родителя.
      const childRetainsAccess =
        input.row.status !== 'cancelled' && input.row.status !== 'rejected';
      return this.canSeeDetails({
        actor: input.actor,
        viewer: this.viewerFor(parent.resource.type.accessJson, input.actor),
        holderUserId: parent.holderUserId,
        createdById: parent.createdById,
        resourceOwnerId: parent.resource.ownerUserId,
        linkedResourceOwnerId: childRetainsAccess ? input.row.resource.ownerUserId : null,
      });
    }
    return this.canSeeDetails({
      actor: input.actor,
      viewer: this.viewerFor(input.row.resource.type.accessJson, input.actor),
      holderUserId: input.row.holderUserId,
      createdById: input.row.createdById,
      resourceOwnerId: input.row.resource.ownerUserId,
      linkedResourceOwnerId: input.activeChildOwnerId ?? null,
    });
  }

  /**
   * Может ли актёр мутировать бронь (редактировать, отменять, возвращать, Р7).
   * Владелец связанного ресурса (водитель) намеренно исключён: он видит детали рейса,
   * но не вправе менять, отменять или закрывать чужую родительскую бронь автомобиля.
   */
  canManageBooking(input: {
    actor: ResourceAccessActor;
    viewer: ResourceTypeViewerAccess;
    holderUserId: string;
    createdById: string;
    resourceOwnerId: string | null;
  }): boolean {
    if (input.actor.canManageAll || input.viewer.canManageResources) return true;
    const uid = input.actor.userId;
    return input.holderUserId === uid || input.createdById === uid || input.resourceOwnerId === uid;
  }

  /**
   * Может ли актёр утверждать/отклонять заявку (`decide`, Р7).
   * Безусловное право есть только у `calendar.manage_all`.
   * Для каждого контура с `requiresApproval` требуется право управления типом или `ownerUserId`;
   * если согласования требуют оба контура (основной и связанный), право должно быть на оба.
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
    if (input.actor.canManageAll) return true;
    const uid = input.actor.userId;
    const mainNeeds = input.requiresApproval ?? true;
    const linkedNeeds = Boolean(input.linkedRequiresApproval);
    const canMain = input.viewer.canManageResources || input.resourceOwnerId === uid;
    const canLinked =
      Boolean(input.linkedViewer?.canManageResources) || input.linkedResourceOwnerId === uid;
    if (mainNeeds && linkedNeeds) return canMain && canLinked;
    if (mainNeeds) return canMain;
    if (linkedNeeds) return canLinked;
    return canMain;
  }
}
