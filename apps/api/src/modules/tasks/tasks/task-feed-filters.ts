import { statesOfPhase, type ListTasksQuery } from '@nodus/contracts';

import type { Prisma } from '../../../generated/prisma/client.js';
import { escapeLikePattern } from '../../../core/database/like-pattern.js';

/** Фильтры фида задач поверх видимости (роль смотрящего, колонка, проект, папка,
 *  ответственный, родитель, тип, просрочка, поиск по названию / «ПП-N»). Вынесено
 *  из `TasksQueryRepository` ради соблюдения лимита I5 (≤ 300 строк). */
export function buildTaskFeedFilters(
  q: ListTasksQuery,
  me: string,
  now: Date,
  hiddenProjectIds: readonly string[] = [],
): Prisma.TaskWhereInput[] {
  const and: Prisma.TaskWhereInput[] = [];
  if (q.role === 'assignee') and.push({ assigneeId: me });
  if (q.role === 'creator') and.push({ creatorId: me });
  if (q.role === 'coexecutor' || q.role === 'observer') {
    and.push({ participants: { some: { userId: me, role: q.role } } });
  }
  if (q.stageId) and.push({ stageId: q.stageId });
  if (q.stageIds && q.stageIds.length > 0) and.push({ stageId: { in: q.stageIds } });
  if (q.recentClosedDays) {
    const cutoff = new Date(now.getTime() - q.recentClosedDays * 86_400_000);
    and.push({
      OR: [{ systemState: { not: 'closed' } }, { completedAt: { gte: cutoff } }],
    });
  }
  if (q.projectId) {
    and.push(
      hiddenProjectIds.includes(q.projectId) ? { id: { in: [] } } : { projectId: q.projectId },
    );
  }
  if (q.nodeId) {
    and.push(
      hiddenProjectIds.length > 0
        ? {
            AND: [
              { nodeId: q.nodeId },
              { OR: [{ projectId: null }, { projectId: { notIn: [...hiddenProjectIds] } }] },
            ],
          }
        : { nodeId: q.nodeId },
    );
  }
  if (q.assigneeId) and.push({ assigneeId: q.assigneeId });
  if (q.parentId) and.push({ parentId: q.parentId });
  if (q.typeId) and.push({ typeId: q.typeId });
  if (q.overdue) {
    and.push({ deadline: { lt: now }, systemState: { in: [...statesOfPhase('open')] } });
  }
  if (q.search) {
    const n = Number(q.search.replace(/^ПП-/i, ''));
    const needle = escapeLikePattern(q.search);
    and.push({
      OR: [
        { title: { contains: needle, mode: 'insensitive' } },
        ...(Number.isSafeInteger(n) && n > 0 && n <= 2_147_483_647 ? [{ number: n }] : []),
      ],
    });
  }
  return and;
}
