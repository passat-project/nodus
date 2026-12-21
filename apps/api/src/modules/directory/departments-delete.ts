import { DIRECTORY_EVENTS, ErrorCode, type AuthUser } from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import type { EventBus } from '../../core/events/event-bus.js';
import type { DepartmentsRepository } from './departments.repository.js';
import type { ManagerDerivationService } from './manager-derivation.service.js';
import type { RoleAssignmentGuard } from './role-assignment-guard.service.js';
import type { RoleAudienceRepository } from './role-audience.repository.js';
import type { UsersRepository } from './users.repository.js';

/** Зависимости удаления подразделения (#881) — без Nest-инъекции, чтобы
 *  сервис оставался ≤ 300 строк (I5), а транзакция — у вызывающего. */
export interface DepartmentDeleteDeps {
  departments: DepartmentsRepository;
  users: UsersRepository;
  audience: RoleAudienceRepository;
  managers: ManagerDerivationService;
  eventBus: EventBus;
  guard: RoleAssignmentGuard;
}

/**
 * Жёсткое удаление подразделения с переносом (#881): дети и прямые сотрудники
 * (включая уволенных) уходят к родителю; роли узла снимаются каскадом,
 * активным сотрудникам поддерева отзываются access-токены. Главная карточка
 * (единственный management-корень) и legal-узлы не удаляются. Вызывается в
 * транзакции сервиса под advisory-локом дерева.
 */
export async function deleteDepartmentWithTransfer(
  id: string,
  actor: AuthUser,
  tx: TransactionClient,
  deps: DepartmentDeleteDeps,
): Promise<void> {
  const deptId = id.toLowerCase();
  if (!(await deps.departments.lockForUpdate(deptId, tx))) {
    throw DomainException.notFound('Department not found');
  }
  const node = await deps.departments.findById(deptId, tx);
  if (!node) {
    throw DomainException.notFound('Department not found');
  }
  if (node.kind === 'legal') {
    throw new DomainException(
      ErrorCode.DIRECTORY_DEPARTMENT_LEGAL_FORBIDDEN,
      'Legal department cannot be deleted',
      { id: deptId },
    );
  }
  // Главная карточка компании — единственный management-корень (#982).
  // Второй корень — аномалия данных: удаление отклоняем, а не плодим корни.
  if (node.parentId === null) {
    throw new DomainException(
      ErrorCode.DIRECTORY_DEPARTMENT_ROOT_FORBIDDEN,
      'Management department root cannot be deleted',
      { id: deptId, reason: 'root' },
    );
  }
  const parentId = node.parentId;
  // Снимки ДО мутаций: роли, активная аудитория и bind-снимок поддерева (W9-01).
  const childIds = await deps.departments.findDirectChildIds(deptId, tx);
  const userIds = await deps.users.findIdsByDepartmentId(deptId, tx);
  const roleIds = await deps.audience.roleIdsOfDepartments([deptId], tx);
  const subtreeUserIds = await deps.audience.departmentUserIds(deptId, tx);

  let bindIds: string[] = [];
  let beforeByIds: Map<string, string[]> | null = null;
  if (childIds.length > 0 || userIds.length > 0) {
    const subtreeIds = await deps.departments.findSubtreeIds(deptId, tx);
    const activeIds = await deps.users.findActiveIdsByDepartmentIds(subtreeIds, tx);
    const invitedIds = await deps.users.findInvitedIdsByDepartmentIds(subtreeIds, tx);
    bindIds = [...activeIds, ...invitedIds];
    if (bindIds.length > 0) {
      // Порядок замков DAG: tree → department → adminRole → users ДО bind-снимка (исключает TOCTOU).
      await deps.guard.lockAdminRole(tx);
      beforeByIds = await deps.guard.snapshotEffectiveRoles(bindIds, tx, { includeInactive: true });
    }
  }

  if (childIds.length > 0) {
    await deps.departments.reparentChildren(deptId, parentId, tx);
  }
  if (userIds.length > 0) {
    await deps.users.moveDepartment(userIds, parentId, tx);
  }
  // Роли/замы узла уходят каскадом FK; сама строка исчезает.
  await deps.departments.deleteById(deptId, tx);
  // Руководитель — производное поле (#923): у переехавших сотрудников и
  // поддерева детей ближайший глава мог измениться.
  if (userIds.length > 0) {
    await deps.managers.recomputeUsers(userIds, tx);
  }
  if (childIds.length > 0) {
    await deps.managers.recomputeDepartments(childIds, tx);
  }
  // W9-01: подъём поддерева к родителю не должен давать эскалацию прав (вкл. приглашённых).
  if (beforeByIds !== null) {
    await deps.guard.assertNoEscalationForUsers(actor, bindIds, beforeByIds, tx, {
      includeInactive: true,
    });
  }

  await deps.eventBus.emit(
    tx,
    DIRECTORY_EVENTS.DEPARTMENT_DELETED,
    { departmentId: deptId, name: node.name, parentId, childDepartmentIds: childIds, userIds },
    { actorId: actor.id, aggregateType: 'department', aggregateId: deptId },
  );
  if (subtreeUserIds.length === 0) return;
  for (const roleId of roleIds) {
    await deps.eventBus.emit(
      tx,
      DIRECTORY_EVENTS.ROLE_ACCESS_CHANGED,
      { roleId, reason: 'membership', userIds: [...subtreeUserIds] },
      { actorId: actor.id, aggregateType: 'role', aggregateId: roleId },
    );
  }
}
