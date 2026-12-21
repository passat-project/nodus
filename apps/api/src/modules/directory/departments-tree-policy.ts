import { DIRECTORY_EVENTS, ErrorCode, type UpdateDepartmentDto } from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import type { EventBus } from '../../core/events/event-bus.js';
import {
  MAX_DEPARTMENT_DEPTH,
  type DepartmentRow,
  type DepartmentsRepository,
} from './departments.repository.js';
import type { RoleAssignmentGuard } from './role-assignment-guard.service.js';
import type { RoleAudienceRepository } from './role-audience.repository.js';
import type { UsersRepository } from './users.repository.js';

/** Зависимости для проверки глубины, bind-снимка и эмита событий при переносе узла. */
export interface DepartmentMoveDeps {
  departments: DepartmentsRepository;
  users: UsersRepository;
  guard: RoleAssignmentGuard;
  audience: RoleAudienceRepository;
  eventBus: EventBus;
}

/** Снимок эффективных ролей поддерева до переноса узла (#490, #1639). */
export interface DepartmentEscalationSnapshot {
  activeIds: string[];
  beforeByIds: Map<string, string[]>;
}

/** Проверяет допустимость глубины при создании дочернего подразделения (W9-01). */
export async function assertCreateDepartmentDepth(
  departments: DepartmentsRepository,
  parentId: string,
  tx: TransactionClient,
): Promise<void> {
  const parentChain = await departments.findParentChain(parentId, tx);
  if (parentChain.length >= MAX_DEPARTMENT_DEPTH) {
    throw new DomainException(ErrorCode.CONFLICT, 'Department tree depth limit exceeded', {
      parentId,
      maxDepth: MAX_DEPARTMENT_DEPTH,
      reason: 'max_depth',
    });
  }
}

/** Проверяет отсутствие самоцикла, существование родителя и цикл в цепи предков (W9-02). */
export async function resolveMoveParentChain(
  departments: DepartmentsRepository,
  deptId: string,
  parentId: string | null | undefined,
  tx: TransactionClient,
): Promise<string[]> {
  if (parentId === deptId) {
    throw new DomainException(ErrorCode.CONFLICT, 'Department tree cycle', {
      id: deptId,
      parentId,
    });
  }
  if (parentId) {
    await departments.lockForUpdate(parentId, tx);
    if (!(await departments.findById(parentId, tx))) {
      throw DomainException.notFound('Department not found');
    }
  }
  if (parentId === undefined || parentId === null) return [];
  const newParentChain = await departments.findParentChain(parentId, tx);
  if (newParentChain.includes(deptId)) {
    throw new DomainException(ErrorCode.CONFLICT, 'Department tree cycle', {
      id: deptId,
      parentId,
    });
  }
  return newParentChain;
}

/** Проверяет отсутствие цикла и соблюдение лимита глубины при переносе узла (W9-01/W9-02). */
export async function assertMoveDepartmentDepth(
  departments: DepartmentsRepository,
  deptId: string,
  parentId: string,
  newParentChain: readonly string[],
  tx: TransactionClient,
): Promise<void> {
  const subtreeHeight = await departments.findSubtreeHeight(deptId, tx);
  if (newParentChain.length + subtreeHeight > MAX_DEPARTMENT_DEPTH) {
    throw new DomainException(ErrorCode.CONFLICT, 'Department tree depth limit exceeded', {
      id: deptId,
      parentId,
      maxDepth: MAX_DEPARTMENT_DEPTH,
      reason: 'max_depth',
    });
  }
}

/**
 * Снимок «до» для bind-проверки (#490, #1639): активные и приглашённые
 * сотрудники поддерева (для отзыва токенов — только `activeIds`).
 */
export async function collectDepartmentEscalationSnapshot(
  deps: Pick<DepartmentMoveDeps, 'departments' | 'users' | 'guard'>,
  id: string,
  current: DepartmentRow,
  dto: UpdateDepartmentDto,
  tx: TransactionClient,
): Promise<DepartmentEscalationSnapshot | null> {
  if (dto.parentId === undefined || dto.parentId === current.parentId) return null;
  const subtree = await deps.departments.findSubtreeIds(id, tx);
  const activeIds = await deps.users.findActiveIdsByDepartmentIds(subtree, tx);
  const invitedIds = await deps.users.findInvitedIdsByDepartmentIds(subtree, tx);
  const bindIds = [...activeIds, ...invitedIds];
  if (bindIds.length === 0) return null;
  const beforeByIds = await deps.guard.snapshotEffectiveRoles(bindIds, tx, {
    includeInactive: true,
  });
  return { activeIds, beforeByIds };
}

/**
 * Эмитит `directory.role.access_changed` (#866) по всем ролям, привязанным к
 * предкам, отличающимся между старым и новым положением подразделения.
 */
export async function emitMovedDepartmentAccessChanged(
  deps: Pick<DepartmentMoveDeps, 'departments' | 'audience' | 'eventBus'>,
  tx: TransactionClient,
  oldParentId: string | null,
  newParentChain: readonly string[],
  activeIds: readonly string[],
  actorId: string,
): Promise<void> {
  if (activeIds.length === 0) return;
  const oldChain = oldParentId ? await deps.departments.findParentChain(oldParentId, tx) : [];
  const movedParents = [...new Set([...oldChain, ...newParentChain])].filter(
    (departmentId) => !(oldChain.includes(departmentId) && newParentChain.includes(departmentId)),
  );
  const roleIds = await deps.audience.roleIdsOfDepartments(movedParents, tx);
  for (const roleId of roleIds) {
    await deps.eventBus.emit(
      tx,
      DIRECTORY_EVENTS.ROLE_ACCESS_CHANGED,
      { roleId, reason: 'membership', userIds: [...activeIds] },
      { actorId, aggregateType: 'role', aggregateId: roleId },
    );
  }
}
