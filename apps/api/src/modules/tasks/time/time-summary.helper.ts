import {
  Permission,
  type AuthUser,
  type TimeEntriesSummary,
  type TimeEntriesSummaryQuery,
} from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import { visibleTasksWhere, type Viewer } from '../access/task-visibility.js';
import type { TimeEntriesRepository } from './time-entries.repository.js';

/**
 * Сводка закрытых и ручных трудозатрат сотрудника за период (`GET /tasks/time-entries/summary`, #1855).
 * Вынесена из `time.service.ts` по I5 (лимит строк файла).
 *
 * Контроль доступа (I8, fail-closed):
 * - свои трудозатраты доступны всегда;
 * - трудозатраты другого сотрудника — только руководителю (`subordinateIds`) или
 *   при наличии `task.view_all` (иначе 403);
 * - агрегация всегда ограничивается задачами, видимыми смотрящему через `visibleTasksWhere(viewer, 'all')`,
 *   включая `AiPrivacyContext` (`excludeConfidential`) и `hiddenProjectIds`.
 */
export async function buildTimeEntriesSummary(
  user: AuthUser,
  viewer: Viewer,
  q: TimeEntriesSummaryQuery,
  repo: TimeEntriesRepository,
  projects?: ProjectReader,
): Promise<TimeEntriesSummary> {
  const targetUserId = q.userId ?? user.id;
  const canReadTarget =
    targetUserId === user.id ||
    viewer.permissions.includes(Permission.TASK_VIEW_ALL) ||
    viewer.subordinateIds.includes(targetUserId);
  if (!canReadTarget) {
    throw DomainException.forbidden('Нет доступа к трудозатратам другого сотрудника');
  }
  const fromDate = new Date(`${q.from}T00:00:00.000Z`);
  const toDate = new Date(`${q.to}T00:00:00.000Z`);
  const raw = await repo.summarizeVisibleByUser({
    userId: targetUserId,
    from: fromDate,
    to: toDate,
    ...(q.projectId ? { projectId: q.projectId } : {}),
    hiddenProjectIds: viewer.hiddenProjectIds,
    taskWhere: visibleTasksWhere(viewer, 'all') as Record<string, unknown>,
    limit: q.limit,
  });
  const projectIds = [
    ...new Set(raw.byTask.map((row) => row.projectId).filter((id): id is string => id !== null)),
  ];
  const projectNames =
    projectIds.length > 0 && projects
      ? new Map((await projects.refsFor(user, projectIds)).map((ref) => [ref.id, ref.name]))
      : new Map<string, string>();
  return {
    userId: targetUserId,
    from: q.from,
    to: q.to,
    totalMinutes: raw.totalMinutes,
    totalEntries: raw.totalEntries,
    tasksCount: raw.tasksCount,
    byTask: raw.byTask.map((row) => ({
      ...row,
      projectName: row.projectId ? (projectNames.get(row.projectId) ?? null) : null,
    })),
  };
}
