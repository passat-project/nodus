import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { ProjectParticipantsRepository } from '../project-participants.repository.js';
import type { ProjectsRepository } from '../projects.repository.js';

/** Возвращает активных сотрудников, держащих указанные проектные роли (`manager`, `assistant`, `participant`, `observer`). */
export async function resolveProjectPeopleOfRoles(
  deps: {
    projects: ProjectsRepository;
    participants: ProjectParticipantsRepository;
    profiles: UserProfileReader;
  },
  tx: TransactionClient,
  projectId: string,
  roles: readonly string[],
): Promise<string[]> {
  const project = await deps.projects.findById(projectId, tx);
  if (!project || roles.length === 0) return [];
  const rows = await deps.participants.rowsOfProject(projectId, tx);
  const wanted = new Set(roles);
  const ids = new Set<string>();
  if (wanted.has('manager')) ids.add(project.managerId);
  if (wanted.has('assistant') && Array.isArray(project.assistantIds)) {
    for (const assistantId of project.assistantIds) {
      if (typeof assistantId === 'string') ids.add(assistantId);
    }
  }
  for (const row of rows) {
    if (row.source === 'manager' && wanted.has('manager')) ids.add(row.userId);
    if (row.source === 'assistant' && wanted.has('assistant')) ids.add(row.userId);
    if ((row.source === 'task' || row.source === 'member') && wanted.has('participant')) {
      ids.add(row.userId);
    }
    if (row.source === 'observer' && wanted.has('observer')) ids.add(row.userId);
  }
  if (ids.size === 0) return [];
  return deps.profiles.filterActiveUserIds([...ids], tx);
}
