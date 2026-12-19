import { ErrorCode, Permission, type AuthUser } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';

/** Заблокированное состояние проекта внутри транзакции смены/отвязки проекта. */
export type LockedProjectState = { visibility: 'open' | 'secret'; status: string };

/**
 * Проверяет, имеет ли пользователь право вынести задачу из исходного проекта:
 * запрещает вынос из архивного (замороженного) проекта, а для секретного проекта
 * требует роль руководителя проекта или глобальное право `project.manage`.
 */
export async function assertCanLeaveProject(
  projects: ProjectReader,
  user: AuthUser,
  sourceProjectId: string,
  locked?: LockedProjectState,
  tx?: TransactionClient,
): Promise<void> {
  if (locked?.status === 'archived') {
    throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Project is archived', {
      projectId: sourceProjectId,
    });
  }
  if (!locked && tx) {
    await projects.assertProjectAttachable(sourceProjectId, tx);
  }
  const visibility = locked?.visibility ?? (await projects.visibilityOf(sourceProjectId, tx));
  if (visibility === 'secret') {
    const rights = await projects.projectTaskRights(user.id, sourceProjectId, tx);
    if (!rights.supervisor && !user.permissions.includes(Permission.PROJECT_MANAGE)) {
      throw DomainException.forbidden('Only project management can move a secret task out');
    }
  }
}

/**
 * Блокирует все затронутые правкой проекты (исходный и целевой) в детерминированном
 * порядке `id ASC` строго до блокировки строки задачи — исключает AB-BA deadlock 40P01
 * и защищает от TOCTOU при параллельной смене видимости или архивации проекта.
 */
export async function lockAffectedProjects(
  projects: ProjectReader,
  tx: TransactionClient,
  projectIds: readonly (string | null | undefined)[],
): Promise<Map<string, LockedProjectState>> {
  const ordered = [
    ...new Set(
      projectIds.filter((pid): pid is string => typeof pid === 'string' && pid.length > 0),
    ),
  ].sort();
  const lockedMap = new Map<string, LockedProjectState>();
  for (const projectId of ordered) {
    const locked = await projects.lockProject(tx, projectId);
    if (locked) lockedMap.set(projectId, locked);
  }
  return lockedMap;
}

/** Все роли участников проекта для фильтрации WS-аудитории секретного проекта. */
export const ALL_PROJECT_ROLES = ['manager', 'assistant', 'participant', 'observer'] as const;

/**
 * Ограничивает аудиторию событий задачи (`task.updated`, `task.assigned`) участниками
 * секретного проекта: внешний наблюдатель, оставшийся в `task_participants` после переноса
 * задачи в секретный проект или перевода проекта `open → secret`, не должен получать
 * по WebSocket метаданные и правки секретной задачи (`title`, `deadline`, `projectId`,
 * `customFieldChanges`). Актёр собственной правки (`extraAllowedIds`, не `foreignWrite`)
 * уже проверен на доступ к секретному проекту и сохраняется в аудитории.
 */
export async function filterSecretProjectAudience(
  projects: ProjectReader,
  projectId: string | null | undefined,
  audience: readonly string[],
  tx?: TransactionClient,
  extraAllowedIds: readonly string[] = [],
): Promise<string[]> {
  if (!projectId || audience.length === 0) return [...audience];
  if (
    typeof projects.visibilityOf !== 'function' ||
    typeof projects.usersWithRoles !== 'function'
  ) {
    return [...audience];
  }
  const visibility = await projects.visibilityOf(projectId, tx);
  if (visibility !== 'secret') return [...audience];
  const members = await projects.usersWithRoles(projectId, ALL_PROJECT_ROLES, tx);
  const allowed = new Set([...members, ...extraAllowedIds]);
  return audience.filter((id) => allowed.has(id));
}
