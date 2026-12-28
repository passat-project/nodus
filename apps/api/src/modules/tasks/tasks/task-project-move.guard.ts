import { ErrorCode, Permission, type AuthUser } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { AiPrivacyContext } from '../../../core/privacy/ai-privacy-context.js';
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
  projects: ProjectReader | undefined,
  projectId: string | null | undefined,
  audience: readonly string[],
  tx?: TransactionClient,
  extraAllowedIds: readonly string[] = [],
): Promise<string[]> {
  if (!projectId || audience.length === 0) return [...audience];
  const extraAllowed = new Set(extraAllowedIds);
  // Fail-closed (W3-04): при отсутствии порта проектов или недоступной видимости
  // не пропускаем посторонних в события задачи с привязкой к проекту.
  if (
    !projects ||
    typeof projects.visibilityOf !== 'function' ||
    typeof projects.usersWithRoles !== 'function'
  ) {
    return audience.filter((id) => extraAllowed.has(id));
  }
  const visibility = await projects.visibilityOf(projectId, tx);
  if (visibility === 'open') return [...audience];
  if (visibility !== 'secret') {
    return audience.filter((id) => extraAllowed.has(id));
  }
  const members = await projects.usersWithRoles(projectId, ALL_PROJECT_ROLES, tx);
  const allowed = new Set([...members, ...extraAllowedIds]);
  return audience.filter((id) => allowed.has(id));
}

/** Фильтрует аудиторию задачи закрытого проекта с сохранением прямых участников,
 *  пока задача активна (`systemState !== 'closed'`, #1794; fail-closed W3-04). */
export function filterActiveTaskAudience(
  projects: ProjectReader | undefined,
  task: {
    projectId: string | null;
    systemState: string;
    creatorId: string;
    assigneeId: string;
    participants: readonly { userId: string }[];
  },
  audience: readonly string[],
  tx?: TransactionClient,
  extraAllowedIds: readonly string[] = [],
): Promise<string[]> {
  if (!task.projectId || audience.length === 0) return Promise.resolve([...audience]);
  const direct =
    Boolean(task.systemState) && task.systemState !== 'closed'
      ? [task.creatorId, task.assigneeId, ...task.participants.map((p) => p.userId)]
      : [];
  return filterSecretProjectAudience(projects, task.projectId, audience, tx, [
    ...direct,
    ...extraAllowedIds,
  ]);
}

/**
 * Проверяет доступ актёра к структуре папок закрытого проекта (#1794, #1965):
 * для закрытого проекта отсекает облачный ИИ и требует членства в проекте либо
 * `PROJECT_VIEW_SECRET`, возвращая единый 403/422 независимо от `nodeId` (без оракула).
 */
export async function assertSecretProjectFolderAccess(
  projects: ProjectReader,
  user: AuthUser,
  projectId: string,
  tx?: TransactionClient,
): Promise<void> {
  const visibility = await projects.visibilityOf(projectId, tx);
  if (visibility !== 'secret') return;
  if (AiPrivacyContext.shouldExcludeConfidential()) {
    throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Project is not available', {
      projectId,
    });
  }
  if (!user.permissions.includes(Permission.PROJECT_VIEW_SECRET)) {
    const members = await projects.usersWithRoles(projectId, ALL_PROJECT_ROLES, tx);
    if (!members.includes(user.id)) {
      throw DomainException.forbidden('Only project members can change task folder');
    }
  }
}

/** Проверяет права актёра на изменение ответственного, проекта или `nodeId` задачи
 *  в закрытом проекте (#1794): исключает оракул состава при смене `assigneeId`,
 *  проверяет всех участников (включая наблюдателей) при переносе и запрещает
 *  внешнему участнику править структуру папок (`nodeId`). */
export async function assertTaskProjectEditGuards(
  projects: ProjectReader,
  user: AuthUser,
  current: {
    projectId: string | null;
    nodeId: string | null;
    creatorId: string;
    assigneeId: string;
    participants: readonly { userId: string }[];
  },
  patch: {
    projectId?: string | null;
    nodeId?: string | null;
    assigneeId?: string;
  },
  assertMembers: (
    actor: AuthUser,
    projectId: string,
    userIds: readonly string[],
    tx?: TransactionClient,
  ) => Promise<void>,
  tx?: TransactionClient,
): Promise<void> {
  const targetProjectId = patch.projectId === undefined ? current.projectId : patch.projectId;
  const changingProject = patch.projectId !== undefined && patch.projectId !== current.projectId;
  const changingAssignee =
    patch.assigneeId !== undefined && patch.assigneeId !== current.assigneeId;
  const changingNode = patch.nodeId !== undefined && patch.nodeId !== current.nodeId;

  if (targetProjectId && (changingProject || changingAssignee)) {
    if (changingProject) {
      await projects.assertTaskProjectVisible(user, targetProjectId, tx);
    } else if (
      changingAssignee &&
      projects.canActorManageTaskParticipants &&
      !(await projects.canActorManageTaskParticipants(user, targetProjectId, tx))
    ) {
      throw DomainException.forbidden('Only project members can change task assignee');
    }
    const assigneeAfter = patch.assigneeId ?? current.assigneeId;
    const memberIds = changingProject
      ? [current.creatorId, assigneeAfter, ...current.participants.map((p) => p.userId)]
      : [assigneeAfter];
    await assertMembers(user, targetProjectId, memberIds, tx);
  } else if (targetProjectId && !changingProject && (changingNode || patch.nodeId === null)) {
    if (patch.nodeId === null) {
      // Снятие узла (`nodeId: null`) разрешено в архивном проекте (#467),
      // но для закрытого проекта проверяем членство независимо от `current.nodeId`
      // (без булева оракула `200`/`403` для внешнего участника) и отсекаем облачный ИИ (#1794).
      await assertSecretProjectFolderAccess(projects, user, targetProjectId, tx);
    } else {
      await projects.assertTaskProjectVisible(user, targetProjectId, tx);
    }
  }
}
