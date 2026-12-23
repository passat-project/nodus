import { ErrorCode, Permission } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { AiPrivacyContext } from '../../../core/privacy/ai-privacy-context.js';
import type { ProjectNodesRepository } from '../project-nodes.repository.js';
import type { ProjectParticipantsRepository } from '../project-participants.repository.js';
import type { ProjectsRepository } from '../projects.repository.js';
import type { ProjectActor, ProjectViewScope } from './project-reader.port.js';

/** Зависимости проверок доступа и состава проектов (вынесено из `ProjectReaderProvider`, I5). */
export interface ProjectReaderGuardDeps {
  projects: ProjectsRepository;
  participants: ProjectParticipantsRepository;
  nodes: ProjectNodesRepository;
  buildScope: (actor: ProjectActor, tx?: TransactionClient) => Promise<ProjectViewScope>;
}

/** Привязка задачи к проекту доступна актёру: проект существует, не в архиве и виден (#432). */
export async function guardTaskProjectVisible(
  deps: ProjectReaderGuardDeps,
  actor: ProjectActor,
  projectId: string,
  tx?: TransactionClient,
): Promise<void> {
  const scope = await deps.buildScope(actor, tx);
  if (!scope.visibleProjectIds.includes(projectId)) {
    throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Project is not available', {
      projectId,
    });
  }
  const project = await deps.projects.findById(projectId, tx);
  if (!project || project.status === 'archived') {
    throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Project is archived', { projectId });
  }
  if (AiPrivacyContext.shouldExcludeConfidential() && project.visibility !== 'open') {
    throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Project is not available', {
      projectId,
    });
  }
}

/** Проект пригоден для привязки письма: существует, не в архиве и открыт в облачном контуре ИИ. */
export async function guardProjectAttachable(
  deps: Pick<ProjectReaderGuardDeps, 'projects'>,
  projectId: string,
  tx?: TransactionClient,
): Promise<void> {
  const project = await deps.projects.findById(projectId, tx);
  if (!project) {
    throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Project is not available', {
      projectId,
    });
  }
  if (project.status === 'archived') {
    throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Project is archived', { projectId });
  }
  if (AiPrivacyContext.shouldExcludeConfidential() && project.visibility !== 'open') {
    throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Project is not available', {
      projectId,
    });
  }
}

/** Строгая проверка состава закрытого проекта (корреспонденция и строгие пути): все должны состоять в проекте. */
export async function guardMembersAllowed(
  deps: Pick<ProjectReaderGuardDeps, 'projects' | 'participants'>,
  projectId: string,
  userIds: readonly string[],
  tx?: TransactionClient,
): Promise<void> {
  const project = await deps.projects.findById(projectId, tx);
  if (!project) {
    throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Project is not available', {
      projectId,
    });
  }
  if (project.status === 'archived') {
    throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Project is archived', { projectId });
  }
  if (project.visibility !== 'secret') return;
  const unique = [...new Set(userIds)];
  if (unique.length === 0) return;
  const rows = await deps.participants.rowsOfProject(projectId, tx);
  const members = new Set(rows.filter((row) => row.source !== 'observer').map((row) => row.userId));
  const outsiders = unique.filter((id) => !members.has(id));
  if (outsiders.length > 0) {
    throw new DomainException(
      ErrorCode.PROJECT_TASK_MEMBERS_INVALID,
      'Task members must be project participants (secret project)',
      { projectId, userIds: outsiders },
    );
  }
}

/** Проверка привлечения участников в задачу закрытого проекта (#1794): привлекать внешних
 *  может только рабочий участник проекта (`source !== 'observer'`) или `project.manage`. */
export async function guardTaskMembersAllowed(
  deps: Pick<ProjectReaderGuardDeps, 'projects' | 'participants'>,
  actor: ProjectActor,
  projectId: string,
  userIds: readonly string[],
  tx?: TransactionClient,
): Promise<void> {
  const project = await deps.projects.findById(projectId, tx);
  if (!project) {
    throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Project is not available', {
      projectId,
    });
  }
  if (project.status === 'archived') {
    throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Project is archived', { projectId });
  }
  if (project.visibility !== 'secret') return;
  const unique = [...new Set(userIds)];
  if (unique.length === 0) return;
  const rows = await deps.participants.rowsOfProject(projectId, tx);
  const members = new Set(rows.filter((row) => row.source !== 'observer').map((row) => row.userId));
  const outsiders = unique.filter((id) => !members.has(id));
  if (outsiders.length === 0) return;
  const actorAllowed =
    members.has(actor.id) ||
    (actor.permissions.includes(Permission.PROJECT_MANAGE) &&
      actor.permissions.includes(Permission.PROJECT_VIEW_SECRET));
  if (!actorAllowed) {
    throw DomainException.forbidden(
      'Only members of a closed project can invite external task participants',
    );
  }
}

/** Право актёра управлять составом участников задачи в этом проекте (#1794). */
export async function checkActorManageTaskParticipants(
  deps: Pick<ProjectReaderGuardDeps, 'projects' | 'participants'>,
  actor: ProjectActor,
  projectId: string,
  tx?: TransactionClient,
): Promise<boolean> {
  const project = await deps.projects.findById(projectId, tx);
  if (!project || project.visibility !== 'secret') return true;
  if (
    actor.permissions.includes(Permission.PROJECT_MANAGE) &&
    actor.permissions.includes(Permission.PROJECT_VIEW_SECRET)
  ) {
    return true;
  }
  const rows = await deps.participants.rowsOfProject(projectId, tx);
  return rows.some((row) => row.userId === actor.id && row.source !== 'observer');
}

/** Узел структуры принадлежит проекту и проект не в архиве (#467). */
export async function guardNodeAllowed(
  deps: Pick<ProjectReaderGuardDeps, 'projects' | 'nodes'>,
  projectId: string,
  nodeId: string,
  tx?: TransactionClient,
): Promise<void> {
  const project = await deps.projects.findById(projectId, tx);
  if (project?.status === 'archived') {
    throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Project is archived', { projectId });
  }
  const node = await deps.nodes.findById(nodeId, tx);
  if (!node || node.projectId !== projectId) {
    throw new DomainException(ErrorCode.PROJECT_NODE_INVALID, 'Node is not available', { nodeId });
  }
}
