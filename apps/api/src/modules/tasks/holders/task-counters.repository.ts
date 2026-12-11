import { Injectable } from '@nestjs/common';
import { EMPTY_UNREAD_BUCKETS, type TaskCounters, type UnreadBuckets } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';

interface TaskCountersRow {
  action_required: number;
  overdue: number;
  total_important: number;
  total_normal: number;
  total_quiet: number;
  assignee_important: number;
  assignee_normal: number;
  creator_important: number;
  creator_normal: number;
  coexecutor_important: number;
  coexecutor_normal: number;
  observer_quiet: number;
}

/** Собирает объект четырёхуровневых счётчиков (молния в задачах всегда 0). */
function bucketsOf(important: number, normal: number, quiet: number): UnreadBuckets {
  return {
    urgent: 0,
    important: Number(important ?? 0),
    normal: Number(normal ?? 0),
    quiet: Number(quiet ?? 0),
  };
}

/**
 * SQL-счётчики раздела «Задачи» (#438, #1416):
 * считает ровно по тому же `visibleTasksSql` + `task_action_holders` + `task_views`,
 * что и канбан/список — цифры на рейке и в переключателе ролей всегда 1:1 с экраном.
 */
@Injectable()
export class TaskCountersRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Количество видимых пользователю задач, ожидающих его действия прямо сейчас. */
  async countActionRequired(visibleSql: Prisma.Sql, userId: string): Promise<number> {
    const rows = await this.prisma.$queryRaw<{ count: number }[]>`
      SELECT COUNT(*)::int AS count
      FROM tasks t
      WHERE (${visibleSql})
        AND EXISTS (
          SELECT 1 FROM task_action_holders h
          WHERE h.task_id = t.id AND h.user_id = ${userId}::uuid
        )`;
    return rows[0]?.count ?? 0;
  }

  /**
   * Полная 4-уровневая сводка счётчиков раздела «Задачи» одним SQL-запросом (#1416):
   * - `important` (красный):
   *   - у текущего держателя шага (включая решающего и постановщика на контроле),
   *     ответственного или соисполнителя открытой задачи — срок истёк или в пределах
   *     `soonEnd` (1 рабочий день по календарю);
   *   - у постановщика — открытая задача, срок которой УЖЕ истёк (`deadline < now`),
   *     без предупреждения «скоро срок».
   * - `normal` (серый): задача в `task_action_holders`, если не попала в красный.
   * - `quiet` (точка): только наблюдатель открытой/незакрытой задачи, если не
   *   открывал её после последнего обновления (`task_views.viewed_at < t.updated_at`).
   *   Цифровых счётчиков у наблюдателя нет никогда.
   * Бессрочные задачи (`deadline IS NULL`) никогда не краснеют.
   * Каждая задача в общем итоге `buckets` учитывается не более одного раза.
   */
  async countSummary(
    visibleSql: Prisma.Sql,
    userId: string,
    now: Date,
    soonEnd: Date,
  ): Promise<TaskCounters> {
    const rows = await this.prisma.$queryRaw<TaskCountersRow[]>`
      WITH scoped AS (
        SELECT
          t.id,
          t.system_state,
          t.deadline,
          t.updated_at,
          (t.assignee_id = ${userId}::uuid) AS is_assignee,
          (t.creator_id = ${userId}::uuid) AS is_creator,
          EXISTS (
            SELECT 1 FROM task_participants tp
            WHERE tp.task_id = t.id AND tp.user_id = ${userId}::uuid AND tp.role = 'coexecutor'
          ) AS is_coexecutor,
          EXISTS (
            SELECT 1 FROM task_participants tp
            WHERE tp.task_id = t.id AND tp.user_id = ${userId}::uuid AND tp.role = 'observer'
          ) AS is_observer,
          EXISTS (
            SELECT 1 FROM task_action_holders h
            WHERE h.task_id = t.id AND h.user_id = ${userId}::uuid
          ) AS is_holder,
          NOT EXISTS (
            SELECT 1 FROM task_views tv
            WHERE tv.task_id = t.id AND tv.user_id = ${userId}::uuid AND tv.viewed_at >= t.updated_at
          ) AS is_unseen
        FROM tasks t
        WHERE (${visibleSql})
          AND t.system_state <> 'closed'
      ),
      classified AS (
        SELECT
          s.*,
          (s.system_state IN ('backlog', 'active', 'paused')) AS is_open,
          (s.system_state = 'done') AS is_review,
          (s.system_state IN ('backlog', 'active', 'paused') AND s.deadline IS NOT NULL AND s.deadline < ${now}) AS is_overdue,
          (s.system_state IN ('backlog', 'active', 'paused', 'done') AND s.deadline IS NOT NULL AND s.deadline <= ${soonEnd}) AS is_soon
        FROM scoped s
      ),
      flags AS (
        SELECT
          c.*,
          (
            ((c.is_holder OR (c.is_open AND (c.is_assignee OR c.is_coexecutor))) AND c.is_soon)
            OR (c.is_creator AND c.is_overdue)
          ) AS total_imp,
          (c.is_assignee AND (c.is_open OR c.is_holder) AND c.is_soon) AS assignee_imp,
          (c.is_creator AND (c.is_overdue OR (c.is_holder AND c.is_soon))) AS creator_imp,
          (c.is_coexecutor AND (c.is_open OR c.is_holder) AND c.is_soon) AS coexecutor_imp,
          (
            c.is_observer
            AND NOT c.is_assignee
            AND NOT c.is_creator
            AND NOT c.is_coexecutor
            AND NOT c.is_holder
            AND c.is_unseen
          ) AS observer_dot
        FROM classified c
      )
      SELECT
        COUNT(*) FILTER (WHERE is_holder)::int AS action_required,
        COUNT(*) FILTER (
          WHERE is_overdue AND (is_assignee OR is_creator OR is_coexecutor OR is_holder)
        )::int AS overdue,
        COUNT(*) FILTER (WHERE total_imp)::int AS total_important,
        COUNT(*) FILTER (WHERE NOT total_imp AND is_holder)::int AS total_normal,
        COUNT(*) FILTER (WHERE NOT total_imp AND NOT is_holder AND observer_dot)::int AS total_quiet,
        COUNT(*) FILTER (WHERE assignee_imp)::int AS assignee_important,
        COUNT(*) FILTER (WHERE is_assignee AND NOT assignee_imp AND is_holder)::int AS assignee_normal,
        COUNT(*) FILTER (WHERE creator_imp)::int AS creator_important,
        COUNT(*) FILTER (WHERE is_creator AND NOT creator_imp AND is_holder)::int AS creator_normal,
        COUNT(*) FILTER (WHERE coexecutor_imp)::int AS coexecutor_important,
        COUNT(*) FILTER (WHERE is_coexecutor AND NOT coexecutor_imp AND is_holder)::int AS coexecutor_normal,
        COUNT(*) FILTER (WHERE observer_dot)::int AS observer_quiet
      FROM flags
    `;
    const row = rows[0];
    if (!row) {
      return {
        actionRequired: 0,
        overdue: 0,
        buckets: { ...EMPTY_UNREAD_BUCKETS },
        byRole: {
          assignee: { ...EMPTY_UNREAD_BUCKETS },
          creator: { ...EMPTY_UNREAD_BUCKETS },
          coexecutor: { ...EMPTY_UNREAD_BUCKETS },
          observer: { ...EMPTY_UNREAD_BUCKETS },
        },
      };
    }
    return {
      actionRequired: Number(row.action_required ?? 0),
      overdue: Number(row.overdue ?? 0),
      buckets: bucketsOf(row.total_important, row.total_normal, row.total_quiet),
      byRole: {
        assignee: bucketsOf(row.assignee_important, row.assignee_normal, 0),
        creator: bucketsOf(row.creator_important, row.creator_normal, 0),
        coexecutor: bucketsOf(row.coexecutor_important, row.coexecutor_normal, 0),
        observer: bucketsOf(0, 0, row.observer_quiet),
      },
    };
  }

  /** Проверяет, видима ли задача пользователю, и фиксирует личное время просмотра (#1416). */
  async markViewedIfVisible(
    visibleSql: Prisma.Sql,
    taskId: string,
    userId: string,
  ): Promise<boolean> {
    const found = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT t.id FROM tasks t
      WHERE t.id = ${taskId}::uuid AND (${visibleSql})
      LIMIT 1`;
    if (found.length === 0) return false;
    const now = new Date();
    await this.prisma.taskView.upsert({
      where: { taskId_userId: { taskId, userId } },
      create: { taskId, userId, viewedAt: now },
      update: { viewedAt: now },
    });
    return true;
  }
}
