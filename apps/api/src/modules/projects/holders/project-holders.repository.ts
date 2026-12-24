import { Injectable } from '@nestjs/common';
import {
  COUNTER_THRESHOLDS,
  staleThresholdCutoff,
  type ProjectCounters,
  type ProjectListItem,
  type UnreadBuckets,
} from '@nodus/contracts';

/** Дополняет строки списка проектов персональными флагами ожидания созревшей вехи (#1416). */
export function attachProjectActionFlags(
  items: readonly ProjectListItem[],
  heldMap: ReadonlyMap<string, Date>,
  now: Date = new Date(),
): ProjectListItem[] {
  const staleAt = staleThresholdCutoff(now, COUNTER_THRESHOLDS.PROJECT_MANUAL_STEP_STALE_HOURS);
  return items.map((item) => {
    const heldAt = heldMap.get(item.id);
    return {
      ...item,
      requiresMyAction: heldAt !== undefined,
      actionOverdue: heldAt !== undefined && heldAt <= staleAt,
    };
  });
}

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { Prisma } from '../../../generated/prisma/client.js';

interface ProjectCountersRow {
  action_required: number;
  important: number;
  normal: number;
  quiet: number;
}

function bucketsOf(important: number, normal: number, quiet: number): UnreadBuckets {
  return {
    urgent: 0,
    important: Number(important ?? 0),
    normal: Number(normal ?? 0),
    quiet: Number(quiet ?? 0),
  };
}

/**
 * Проекция держателей ручной кнопки маршрута проекта (`project_action_holders`)
 * и просмотров (`project_views`) для счётчиков и фильтра «Требует внимания» (#1416).
 */
@Injectable()
export class ProjectHoldersRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Идемпотентная замена набора держателей проекта в транзакции;
   *  при смене непустого `milestoneKey` сбрасывает `createdAt`, чтобы новая веха не наследила просрочку прошлой;
   *  при первичном заполнении после миграции (`'' → key`) сохраняет накопленный `createdAt`. */
  async replaceHolders(
    tx: TransactionClient,
    projectId: string,
    userIds: readonly string[],
    milestoneKey = '',
  ): Promise<{ added: string[]; removed: string[]; reset: string[] }> {
    const desired = [...new Set(userIds)];
    const desiredSet = new Set(desired);
    const existing = await tx.projectActionHolder.findMany({
      where: { projectId },
      select: { userId: true, milestoneKey: true },
    });
    const currentByUser = new Map(existing.map((row) => [row.userId, row.milestoneKey ?? '']));
    const removed = [...currentByUser.keys()].filter((userId) => !desiredSet.has(userId));
    const added = desired.filter((userId) => !currentByUser.has(userId));
    const backfill = desired.filter(
      (userId) =>
        currentByUser.has(userId) && currentByUser.get(userId) === '' && milestoneKey !== '',
    );
    const reset = desired.filter((userId) => {
      const prev = currentByUser.get(userId);
      return prev !== undefined && prev !== '' && prev !== milestoneKey;
    });
    if (removed.length > 0) {
      await tx.projectActionHolder.deleteMany({
        where: { projectId, userId: { in: removed } },
      });
    }
    if (backfill.length > 0) {
      await tx.projectActionHolder.updateMany({
        where: { projectId, userId: { in: backfill } },
        data: { milestoneKey },
      });
    }
    if (reset.length > 0) {
      await tx.projectActionHolder.updateMany({
        where: { projectId, userId: { in: reset } },
        data: { milestoneKey, createdAt: new Date() },
      });
    }
    if (added.length > 0) {
      await tx.projectActionHolder.createMany({
        data: added.map((userId) => ({ projectId, userId, milestoneKey })),
        skipDuplicates: true,
      });
    }
    return { added, removed, reset };
  }

  /** Какие из переданных проектов сейчас ждут нажатия данного сотрудника (projectId → момент созревания вехи). */
  async heldProjectsMap(userId: string, projectIds: readonly string[]): Promise<Map<string, Date>> {
    if (projectIds.length === 0) return new Map();
    const rows = await this.prisma.projectActionHolder.findMany({
      where: { userId, projectId: { in: [...projectIds] } },
      select: { projectId: true, createdAt: true },
    });
    return new Map(rows.map((row) => [row.projectId, row.createdAt]));
  }

  /** Есть ли хотя бы одна строка в `project_action_holders` (для первичного прогрева после миграции). */
  async hasAny(): Promise<boolean> {
    const row = await this.prisma.projectActionHolder.findFirst({ select: { projectId: true } });
    return row !== null;
  }

  /** Пачка всех живых (неархивных, не закрытых) проектов для первичного прогрева (keyset по id). */
  liveAllPage(afterId: string | null, limit: number): Promise<{ id: string }[]> {
    return this.prisma.project.findMany({
      where: {
        archivedAt: null,
        systemState: { not: 'closed' },
        ...(afterId ? { id: { gt: afterId } } : {}),
      },
      orderBy: { id: 'asc' },
      take: limit,
      select: { id: true },
    });
  }

  /** Все активные проекты маршрута для фонового пересчёта при публикации. */
  liveByWorkflowPage(
    workflowId: string,
    afterId: string | null,
    limit: number,
  ): Promise<{ id: string }[]> {
    return this.prisma.project.findMany({
      where: { workflowId, archivedAt: null, ...(afterId ? { id: { gt: afterId } } : {}) },
      orderBy: { id: 'asc' },
      take: limit,
      select: { id: true },
    });
  }

  /** Все проекты, где сотрудник числится держателем (для очистки при деактивации). */
  async projectIdsByUser(userId: string): Promise<string[]> {
    const rows = await this.prisma.projectActionHolder.findMany({
      where: { userId },
      select: { projectId: true },
    });
    return rows.map((row) => row.projectId).sort();
  }

  /** Живые (неархивные, незакрытые) проекты, где сотрудник является участником или руководством (для пересчёта при активации). */
  async liveProjectIdsForUser(userId: string): Promise<string[]> {
    const rows = await this.prisma.project.findMany({
      where: {
        archivedAt: null,
        systemState: { not: 'closed' },
        OR: [{ managerId: userId }, { participants: { some: { userId } } }],
      },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    return rows.map((row) => row.id);
  }

  /**
   * 4-уровневая сводка счётчиков раздела «Проекты» одним SQL-запросом (#1416):
   * - `important` (красный): созревшая ручная веха схемы ждёт нажатия дольше
   *   `staleCutoff` от момента созревания (`project_action_holders.created_at`);
   * - `normal` (серый): созревшая ручная веха схемы ждёт нажатия в пределах суток;
   * - `quiet` (точка): руководитель/помощник, стадия сменилась автоматически
   *   (`last_stage_change_via = 'automation'`), проект не открывался после смены.
   */
  async countSummary(
    userId: string,
    myProjectIds: readonly string[],
    seeAll: boolean,
    staleCutoff: Date,
  ): Promise<ProjectCounters> {
    const visibilitySql = seeAll
      ? Prisma.sql`TRUE`
      : myProjectIds.length > 0
        ? Prisma.sql`(p.visibility = 'open' OR p.id = ANY(ARRAY[${Prisma.join(
            myProjectIds.map((id) => Prisma.sql`${id}::uuid`),
            ', ',
          )}]::uuid[]))`
        : Prisma.sql`(p.visibility = 'open')`;

    const rows = await this.prisma.$queryRaw<ProjectCountersRow[]>`
      WITH scoped AS (
        SELECT
          p.id,
          p.last_stage_change_via,
          (h.user_id IS NOT NULL) AS is_holder,
          h.created_at AS holder_created_at,
          (
            p.manager_id = ${userId}::uuid
            OR p.assistant_ids @> jsonb_build_array(${userId}::text)
          ) AS is_mgmt,
          NOT EXISTS (
            SELECT 1 FROM project_views pv
            WHERE pv.project_id = p.id
              AND pv.user_id = ${userId}::uuid
              AND pv.viewed_at >= p.state_changed_at
          ) AS is_unseen
        FROM projects p
        LEFT JOIN project_action_holders h
          ON h.project_id = p.id AND h.user_id = ${userId}::uuid
        WHERE p.archived_at IS NULL
          AND p.system_state <> 'closed'
          AND ${visibilitySql}
      )
      SELECT
        COUNT(*) FILTER (WHERE is_holder)::int AS action_required,
        COUNT(*) FILTER (WHERE is_holder AND holder_created_at <= ${staleCutoff})::int AS important,
        COUNT(*) FILTER (WHERE is_holder AND holder_created_at > ${staleCutoff})::int AS normal,
        COUNT(*) FILTER (
          WHERE NOT is_holder
            AND is_mgmt
            AND last_stage_change_via = 'automation'
            AND is_unseen
        )::int AS quiet
      FROM scoped
    `;
    const row = rows[0];
    return {
      actionRequired: Number(row?.action_required ?? 0),
      buckets: bucketsOf(row?.important ?? 0, row?.normal ?? 0, row?.quiet ?? 0),
    };
  }

  /** Фиксирует время последнего просмотра проекта (гасит серую точку автосмены). */
  async markViewed(projectId: string, userId: string): Promise<void> {
    const now = new Date();
    await this.prisma.projectView.upsert({
      where: { projectId_userId: { projectId, userId } },
      create: { projectId, userId, viewedAt: now },
      update: { viewedAt: now },
    });
  }
}
