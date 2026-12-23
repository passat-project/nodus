import {
  DIRECTORY_EVENTS,
  ErrorCode,
  type AuthUser,
  type ReorderDepartmentsDto,
} from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import type { EventBus } from '../../core/events/event-bus.js';
import type { DepartmentsRepository } from './departments.repository.js';

/** Зависимости пакетной перестановки подразделений (#1483). */
export interface DepartmentReorderDeps {
  departments: DepartmentsRepository;
  eventBus: EventBus;
}

/**
 * Пакетная перестановка и раскладка по колонкам прямых детей одного родителя (#1483).
 * Выполняется в транзакции под advisory-локом дерева: проверяет, что родитель —
 * активное управленческое подразделение, а все переданные id — его активные
 * прямые дети. Меняет только `sortOrder` и `layoutColumn`, не затрагивая
 * подчинённость (`parentId`), руководителей и права доступа.
 */
export async function reorderDepartments(
  dto: ReorderDepartmentsDto,
  actor: AuthUser,
  tx: TransactionClient,
  deps: DepartmentReorderDeps,
): Promise<void> {
  // Канонические lowercase UUID: ParseUUIDPipe/zod пропускают верхний регистр (W9-02).
  const parentId = dto.parentId.toLowerCase();
  const items = dto.items.map((item) => ({ ...item, id: item.id.toLowerCase() }));
  await deps.departments.lockTree(tx);
  const parent = await deps.departments.findRef(parentId, tx);
  if (!parent) {
    throw DomainException.notFound('Department not found');
  }
  if (!parent.isActive || parent.kind !== 'management') {
    throw new DomainException(ErrorCode.DIRECTORY_REFERENCE_INVALID, 'Invalid parent department', {
      field: 'parentId',
      reason: !parent.isActive ? 'inactive' : 'kind_mismatch',
    });
  }

  const validChildIds = new Set(
    await deps.departments.findActiveChildIdsByParent(parentId, 'management', tx),
  );
  for (const item of items) {
    if (!validChildIds.has(item.id)) {
      throw new DomainException(
        ErrorCode.DIRECTORY_REFERENCE_INVALID,
        'Department is not an active direct child of parent',
        { field: 'items', reason: 'not_child_of_parent', departmentId: item.id },
      );
    }
  }

  await deps.departments.updateChildrenLayout(parentId, items, tx);
  await deps.eventBus.emit(
    tx,
    DIRECTORY_EVENTS.DEPARTMENT_REORDERED,
    {
      parentId,
      departmentIds: items.map((item) => item.id),
    },
    { actorId: actor.id, aggregateType: 'department', aggregateId: parentId },
  );
}
