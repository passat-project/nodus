import { isFinalState, type ProjectRef } from '@nodus/contracts';
import { Prisma, type PrismaClient } from '../../generated/prisma/client.js';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import type { ProjectRefRow } from './projects.repository.types.js';

/** Заблокированная строка проекта внутри транзакции (`SELECT … FOR UPDATE`). */
export interface LockedProjectRow {
  id: string;
  visibility: string;
  status: string;
  stageId: string;
  systemState: string;
  archivedAt: Date | null;
}

/** Блокировка строки проекта в транзакции (`SELECT … FOR UPDATE`). */
export async function lockProjectRowForUpdate(
  tx: TransactionClient,
  id: string,
): Promise<LockedProjectRow | null> {
  const rows = await tx.$queryRaw<
    {
      id: string;
      visibility: string;
      status: string;
      stage_id: string;
      system_state: string;
      archived_at: Date | null;
    }[]
  >(
    Prisma.sql`SELECT id, visibility, status, stage_id, system_state, archived_at FROM projects WHERE id = ${id}::uuid FOR UPDATE`,
  );
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    visibility: row.visibility,
    status: row.status,
    stageId: row.stage_id,
    systemState: row.system_state,
    archivedAt: row.archived_at,
  };
}

/** Число проектов в каждой из указанных стадий (диалог публикации маршрута, #856). */
export async function countProjectsInStages(
  client: PrismaClient | TransactionClient,
  stageIds: readonly string[],
  visibleForUserId?: string,
): Promise<Record<string, number>> {
  if (stageIds.length === 0) return {};
  const rows = await client.project.groupBy({
    by: ['stageId'],
    where: {
      stageId: { in: [...new Set(stageIds)] },
      ...(visibleForUserId
        ? {
            OR: [{ visibility: 'open' }, { participants: { some: { userId: visibleForUserId } } }],
          }
        : {}),
    },
    _count: { _all: true },
  });
  const counts: Record<string, number> = {};
  for (const row of rows) counts[row.stageId] = row._count._all;
  return counts;
}

/** Синхронный пересчёт системной группы проектов стадии после публикации маршрута (#856). */
export async function restateProjectsByStage(
  prisma: PrismaClient,
  stageId: string,
  systemState: string,
): Promise<number> {
  const final = isFinalState(systemState);
  const derivedStatus = final ? 'completed' : 'active';
  const updated = await prisma.$executeRaw(Prisma.sql`
    UPDATE projects
    SET
      system_state = ${systemState},
      status = CASE WHEN archived_at IS NOT NULL THEN 'archived' ELSE ${derivedStatus} END,
      completed_at = CASE WHEN ${final} THEN COALESCE(completed_at, now()) ELSE NULL END,
      state_changed_at = now()
    WHERE stage_id = ${stageId}::uuid
      AND system_state <> ${systemState}
  `);
  return Number(updated);
}

/** Сырые строки ссылок проектов по id (read-порт). */
export async function findProjectRefRowsByIds(
  prisma: PrismaClient,
  ids: readonly string[],
): Promise<ProjectRefRow[]> {
  if (ids.length === 0) return [];
  const rows = await prisma.project.findMany({
    select: {
      id: true,
      typeId: true,
      customFields: true,
      name: true,
      color: true,
      visibility: true,
    },
    where: { id: { in: [...new Set(ids)] } },
  });
  return rows.map((row) => ({
    id: row.id,
    typeId: row.typeId,
    values: row.customFields,
    name: row.name,
    color: row.color as ProjectRef['color'],
    visibility: row.visibility as 'open' | 'secret',
  }));
}
