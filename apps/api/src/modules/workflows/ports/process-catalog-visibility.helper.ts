import {
  hasUnrestrictedTaskTypeAccess,
  isTypeVisible,
  normalizeTypeConfig,
  Permission,
  taskVisibilityOf,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { RoleMembershipReader } from '../../../core/ports/role-membership.port.js';
import type { ProcessTypesRepository } from '../types/process-types.repository.js';
import { typeSubjectOf } from '../types/type-subject.js';
import type { WorkflowRepository } from '../workflow/workflow.repository.js';
import type { TaskTypeVisibilityScope } from './process-catalog-reader.port.js';

/**
 * Хелперы видимости типов задач и разрешения стадий в типы для `ProcessCatalogReaderProvider`
 * (#437, #469): вынесено для соблюдения I5 и единой точки расчёта `restricted` / `access.view`.
 */

/** Срез видимости задач по типам (включая архивные — архивация не раскрывает приватные задачи). */
export async function computeTaskVisibilityScope(
  types: ProcessTypesRepository,
  membership: RoleMembershipReader,
  userId: string,
  tx?: TransactionClient,
): Promise<TaskTypeVisibilityScope> {
  const rows = tx ? await types.list('include', 'task', tx) : await types.list('include', 'task');
  const restricted = rows.filter(
    (row) => taskVisibilityOf(normalizeTypeConfig(row.config).access).mode === 'restricted',
  );
  if (restricted.length === 0) {
    return { restrictedTypeIds: [], allowedRestrictedTypeIds: [] };
  }
  const [baseSubject, permissions] = await Promise.all([
    typeSubjectOf(membership, userId, tx),
    typeof membership.effectivePermissions === 'function'
      ? tx
        ? membership.effectivePermissions(userId, tx)
        : membership.effectivePermissions(userId)
      : Promise.resolve<string[]>([]),
  ]);
  // Пользовательские админ-роли задач с парой `task.view_all + task.manage_any`
  // получают полный доступ к ограниченным типам задач наравне с системным `admin` (#1961).
  const isFullTasksAdmin =
    baseSubject.isAdmin ||
    (permissions.includes(Permission.TASK_VIEW_ALL) &&
      permissions.includes(Permission.TASK_MANAGE_ANY));
  const subject =
    isFullTasksAdmin === baseSubject.isAdmin ? baseSubject : { ...baseSubject, isAdmin: true };
  const restrictedTypeIds: string[] = [];
  const allowedRestrictedTypeIds: string[] = [];
  for (const row of restricted) {
    const config = normalizeTypeConfig(row.config);
    if (hasUnrestrictedTaskTypeAccess({ config }, subject)) {
      allowedRestrictedTypeIds.push(row.id);
    } else {
      restrictedTypeIds.push(row.id);
    }
  }
  return { restrictedTypeIds, allowedRestrictedTypeIds };
}

/** Все типы задач (включая архивные) с `taskVisibility: 'restricted'` (#437). */
export async function listRestrictedTaskTypeIds(types: ProcessTypesRepository): Promise<string[]> {
  const rows = await types.list('include', 'task');
  return rows
    .filter((row) => taskVisibilityOf(normalizeTypeConfig(row.config).access).mode === 'restricted')
    .map((row) => row.id);
}

/** Все типы задач (включая архивные) с ограниченной видимостью или непустым `access.view` (#469). */
export async function listNonPublicTaskTypeIds(types: ProcessTypesRepository): Promise<string[]> {
  const rows = await types.list('include', 'task');
  return rows
    .filter((row) => {
      const access = normalizeTypeConfig(row.config).access;
      return taskVisibilityOf(access).mode === 'restricted' || access.view !== null;
    })
    .map((row) => row.id);
}

/** Виден ли живой тип процесса пользователю по `config.access.view` (#432/#437). */
export async function checkTypeVisibleFor(
  types: ProcessTypesRepository,
  membership: RoleMembershipReader,
  typeId: string,
  userId: string,
): Promise<boolean> {
  const row = await types.findById(typeId);
  if (!row || row.archivedAt) return false;
  const subject = await typeSubjectOf(membership, userId);
  return isTypeVisible(
    { config: normalizeTypeConfig(row.config), creatable: row.creatable },
    subject,
  );
}

/** Сопоставление id стадий задач со всеми id типов процессов их маршрута (1:N, включая архивные, #469). */
export async function mapTaskTypeIdsByStageIds(
  types: ProcessTypesRepository,
  workflows: WorkflowRepository,
  stageIds: readonly string[],
): Promise<Map<string, string[]>> {
  const unique = [...new Set(stageIds)];
  if (unique.length === 0) return new Map();
  const [stages, wfByType] = await Promise.all([
    workflows.stagesByIds(unique),
    types.workflowMap(),
  ]);
  const typesByWf = new Map<string, string[]>();
  for (const [typeId, workflowId] of wfByType) {
    const bucket = typesByWf.get(workflowId);
    if (bucket) bucket.push(typeId);
    else typesByWf.set(workflowId, [typeId]);
  }
  const result = new Map<string, string[]>();
  for (const stage of stages) {
    const ids = typesByWf.get(stage.workflowId);
    if (ids && ids.length > 0) result.set(stage.id, [...ids]);
  }
  return result;
}
