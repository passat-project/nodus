import { Permission } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { RoleMembershipReader } from '../../../core/ports/role-membership.port.js';
import type {
  ProjectActor,
  ProjectChatReader,
  ProjectReader,
} from '../../projects/ports/project-reader.port.js';
import { canViewConfidential } from './letter-access.js';

/**
 * Возвращает множество скрытых от сотрудника закрытых проектов для фильтрации писем (#2038).
 * Держатели `correspondence.view_confidential` не ограничиваются списком скрытых проектов.
 */
export async function hiddenProjectIdsForLetterViewer(
  viewer: ProjectActor,
  projects?: ProjectReader,
  tx?: TransactionClient,
  fresh = false,
): Promise<ReadonlySet<string>> {
  if (canViewConfidential(viewer) || !projects) return new Set();
  const scope =
    fresh && !tx && typeof projects.freshViewScopeFor === 'function'
      ? await projects.freshViewScopeFor(viewer)
      : typeof projects.viewScopeFor === 'function'
        ? await projects.viewScopeFor(viewer, tx)
        : null;
  return new Set(scope?.hiddenProjectIds ?? []);
}

/**
 * Проверяет, скрыто ли письмо для сотрудника из-за привязки к чужому закрытому проекту (#2038).
 */
export async function isLetterHiddenBySecretProject(
  viewer: ProjectActor,
  projectId: string | null | undefined,
  projects?: ProjectReader,
  tx?: TransactionClient,
  fresh = false,
): Promise<boolean> {
  if (!projectId || canViewConfidential(viewer) || !projects) return false;
  const hidden = await hiddenProjectIdsForLetterViewer(viewer, projects, tx, fresh);
  return hidden.has(projectId);
}

/**
 * Проверяет, является ли проект закрытым (`visibility !== 'open'`) через `ProjectReader` (#2038).
 * Приоритетно читает `visibilityOf` (независимо от фичефлага `projects`, I10) и действует fail-closed
 * при наличии порта; при отсутствии самого порта возвращает `false` (изолированные unit-тесты без projects).
 */
export async function isLetterProjectSecret(
  projectId: string | null | undefined,
  projects?: ProjectReader,
  tx?: TransactionClient,
): Promise<boolean> {
  if (!projectId || !projects) return false;
  if (typeof projects.visibilityOf === 'function') {
    return (await projects.visibilityOf(projectId, tx)) !== 'open';
  }
  if (typeof projects.knowledgeStates === 'function') {
    const states = await projects.knowledgeStates([projectId], tx);
    return states.get(projectId)?.visibility !== 'open';
  }
  return true;
}

/**
 * Строит множество сотрудников, которым разрешено видеть/получать события письма закрытого проекта (#2038):
 * участники проекта (`roster`: `memberIds` + `managerId`) + держатели `correspondence.view_confidential`
 * и `project.view_secret`. Возвращает `null`, если проект открытый или не задан.
 */
export async function secretProjectAllowedUsers(
  projectId: string | null | undefined,
  projects?: ProjectReader,
  projectChat?: ProjectChatReader,
  membership?: RoleMembershipReader,
  tx?: TransactionClient,
): Promise<ReadonlySet<string> | null> {
  if (!(await isLetterProjectSecret(projectId, projects, tx))) return null;
  const allowed = new Set<string>();
  const [roster, confHolders, secretHolders] = await Promise.all([
    projectChat && typeof projectChat.roster === 'function'
      ? projectChat.roster(projectId!, tx)
      : Promise.resolve(null),
    membership ? membership.holdersOf(Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL, tx) : [],
    membership ? membership.holdersOf(Permission.PROJECT_VIEW_SECRET, tx) : [],
  ]);
  if (roster) {
    if (roster.managerId) allowed.add(roster.managerId);
    for (const id of roster.memberIds) allowed.add(id);
  }
  for (const holder of confHolders) allowed.add(holder.id);
  for (const holder of secretHolders) allowed.add(holder.id);
  return allowed;
}
