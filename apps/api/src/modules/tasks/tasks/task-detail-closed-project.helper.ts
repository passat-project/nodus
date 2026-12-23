import type { AuthUser, ProjectRef, TaskAccess } from '@nodus/contracts';

import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import { visibleTasksWhere, type Viewer } from '../access/task-visibility.js';
import { ALL_PROJECT_ROLES } from './task-project-move.guard.js';
import type { TasksQueryRepository } from './tasks-query.repository.js';

/** Вычисляет контекст закрытого проекта для детальной карточки задачи (#1794):
 *  - ограничивает `canManageParticipants` внешним участникам закрытого проекта;
 *  - маскирует `parentId` при невидимом родителе;
 *  - вычисляет `externalParticipantIds` для смотрящих с доступом к закрытому проекту. */
export async function resolveTaskDetailClosedProject(params: {
  user: AuthUser;
  viewer: Viewer;
  row: {
    projectId: string | null;
    parentId: string | null;
    creatorId: string;
    assigneeId: string;
    participants: readonly { userId: string }[];
  };
  access: TaskAccess;
  projectRef: ProjectRef | null;
  projects?: ProjectReader;
  reads: Pick<TasksQueryRepository, 'isVisible'>;
}): Promise<{
  access: TaskAccess;
  visibleProjectId: string | null;
  parentVisible: boolean;
  externalParticipantIds: string[];
}> {
  const { user, viewer, row, projectRef, projects, reads } = params;
  const visibleProjectId =
    row.projectId && projectRef && projectRef.accessible !== false ? row.projectId : null;
  const isSecretOrUnknown = Boolean(row.projectId) && projectRef?.visibility !== 'open';
  const needCanManageCheck =
    params.access.canManageParticipants &&
    isSecretOrUnknown &&
    Boolean(projects?.canActorManageTaskParticipants);
  const needExternalList =
    Boolean(visibleProjectId) &&
    projectRef?.visibility === 'secret' &&
    Boolean(projects?.usersWithRoles);

  // Параллелим независимые чтения и не ходим в БД за ролями проекта на открытых задачах (#1794).
  const [canManageParticipants, parentVisible, projectMembersList] = await Promise.all([
    needCanManageCheck
      ? projects!.canActorManageTaskParticipants!(user, row.projectId!)
      : Promise.resolve(params.access.canManageParticipants),
    row.parentId && typeof reads.isVisible === 'function'
      ? reads.isVisible(row.parentId, visibleTasksWhere(viewer, 'all'))
      : Promise.resolve(Boolean(row.parentId)),
    needExternalList
      ? projects!.usersWithRoles!(visibleProjectId!, ALL_PROJECT_ROLES)
      : Promise.resolve<string[] | null>(null),
  ]);

  const access =
    canManageParticipants === params.access.canManageParticipants
      ? params.access
      : { ...params.access, canManageParticipants };
  let externalParticipantIds: string[] = [];
  if (projectMembersList) {
    const projectMembers = new Set(projectMembersList);
    const taskUserIds = [
      ...new Set([row.creatorId, row.assigneeId, ...row.participants.map((p) => p.userId)]),
    ];
    externalParticipantIds = taskUserIds.filter((uid) => !projectMembers.has(uid));
  }
  return { access, visibleProjectId, parentVisible, externalParticipantIds };
}
