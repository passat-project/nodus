import { Inject, Injectable, Optional } from '@nestjs/common';
import { statesOfPhase } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import { Prisma } from '../../../generated/prisma/client.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import { ViewerResolver, visibleTasksSql, visibleTasksWhere } from '../access/task-visibility.js';
import { ProjectStaffingProvider } from './project-staffing.provider.js';
import {
  queryActiveParticipantTaskIds,
  queryActiveParticipantTaskIdsByProjects,
  queryActiveTaskCountsByUsers,
  queryExternalActiveTaskHolders,
} from './task-project-active.queries.js';
import type {
  ProjectTaskStaffing,
  TaskNodeRollup,
  TaskProjectReader,
} from './task-project-reader.port.js';

/** Строка сырого агрегата узла (даты — timestamptz). */
interface RollupRow {
  node_id: string;
  task_count: number;
  done_count: number;
  planned_minutes: number;
  spent_minutes: number;
  nearest_deadline: Date | null;
  latest_deadline: Date | null;
}

/**
 * Реализация read-порта TaskProjectReader: доступ к таблицам задач —
 * только здесь (I3/I6); наблюдатели задач в состав проекта не попадают
 * (вердикт 29.10 — зеркало involves() без participants-наблюдателей).
 */
@Injectable()
export class TaskProjectReaderProvider implements TaskProjectReader {
  constructor(
    private readonly prisma: PrismaService,
    private readonly staffing: ProjectStaffingProvider,
    @Optional() private readonly viewers?: ViewerResolver,
    @Optional() @Inject(PROCESS_CATALOG_READER) private readonly catalog?: ProcessCatalogReader,
  ) {}

  async membersOf(projectId: string, tx?: TransactionClient): Promise<string[]> {
    const rows = await (tx ?? this.prisma).$queryRaw<{ user_id: string }[]>`
      SELECT DISTINCT u.user_id FROM (
        SELECT creator_id AS user_id FROM tasks
        WHERE project_id = ${projectId}::uuid AND deleted_at IS NULL
        UNION
        SELECT assignee_id AS user_id FROM tasks
        WHERE project_id = ${projectId}::uuid AND deleted_at IS NULL
        UNION
        SELECT tp.user_id FROM task_participants tp
        JOIN tasks t ON t.id = tp.task_id
        WHERE t.project_id = ${projectId}::uuid AND t.deleted_at IS NULL
          AND tp.role = 'coexecutor'
      ) u
    `;
    return rows.map((row) => row.user_id);
  }

  async roleHolderIds(projectId: string): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ user_id: string }[]>`
      SELECT DISTINCT u.user_id FROM (
        SELECT creator_id AS user_id FROM tasks
        WHERE project_id = ${projectId}::uuid AND deleted_at IS NULL
        UNION
        SELECT assignee_id AS user_id FROM tasks
        WHERE project_id = ${projectId}::uuid AND deleted_at IS NULL
        UNION
        SELECT tp.user_id FROM task_participants tp
        JOIN tasks t ON t.id = tp.task_id
        WHERE t.project_id = ${projectId}::uuid AND t.deleted_at IS NULL
      ) u
    `;
    return rows.map((row) => row.user_id);
  }

  async staffingOf(
    projectId: string,
    opts: { viewer?: { id: string; permissions: readonly string[] }; tx?: TransactionClient } = {},
  ): Promise<ProjectTaskStaffing> {
    return this.staffing.staffingOf(projectId, opts);
  }

  async detachObservers(
    tx: TransactionClient,
    projectId: string,
    userIds: readonly string[],
  ): Promise<void> {
    return this.staffing.detachObservers(tx, projectId, userIds);
  }

  async activeTaskCountsByUsers(
    projectId: string,
    userIds: readonly string[],
    actor?: { id: string; permissions: readonly string[] },
  ) {
    const visibilitySql =
      actor && this.viewers
        ? visibleTasksSql(await this.viewers.resolve(actor), 'all', 't')
        : Prisma.empty;
    return queryActiveTaskCountsByUsers(this.prisma, projectId, userIds, visibilitySql);
  }

  activeParticipantTaskIds(projectId: string, userIds: readonly string[]) {
    return queryActiveParticipantTaskIds(this.prisma, projectId, userIds);
  }

  activeParticipantTaskIdsByProjects(projectIds: readonly string[], userIds: readonly string[]) {
    return queryActiveParticipantTaskIdsByProjects(this.prisma, projectIds, userIds);
  }

  async externalActiveTaskHolders(
    projectId: string,
    projectMemberIds: readonly string[],
    actor: { id: string; permissions: readonly string[] },
  ) {
    const visibilityWhere: Prisma.TaskWhereInput = this.viewers
      ? visibleTasksWhere(await this.viewers.resolve(actor), 'all')
      : {
          OR: [
            { confidential: false },
            { creatorId: actor.id },
            { assigneeId: actor.id },
            { participants: { some: { userId: actor.id } } },
          ],
        };
    return queryExternalActiveTaskHolders(
      this.prisma,
      projectId,
      projectMemberIds,
      visibilityWhere,
    );
  }

  async roleTasksOf(
    projectId: string,
    userId: string,
    actor?: { id: string; permissions: readonly string[] },
  ): Promise<{ id: string; number: number; title: string }[]> {
    const rows = await this.prisma.task.findMany({
      where: {
        projectId,
        deletedAt: null,
        OR: [{ creatorId: userId }, { assigneeId: userId }, { participants: { some: { userId } } }],
      },
      select: { id: true, number: true, title: true },
      orderBy: { number: 'asc' },
    });
    if (!actor || !this.viewers || rows.length === 0) return rows;
    // Security (#437): блокировку снятия участника сохраняем, но заголовки
    // невидимых инициатору задач (приватных типов / конфиденциальных) маскируем.
    const viewer = await this.viewers.resolve(actor);
    const visible = await this.prisma.task.findMany({
      where: {
        id: { in: rows.map((row) => row.id) },
        AND: [visibleTasksWhere(viewer, 'all')],
      },
      select: { id: true },
    });
    const visibleIds = new Set(visible.map((row) => row.id));
    return rows.map((row) =>
      visibleIds.has(row.id) ? row : { id: row.id, number: row.number, title: `#${row.number}` },
    );
  }

  async projectIdOf(taskId: string): Promise<string | null> {
    const rows = await this.prisma.$queryRaw<{ project_id: string | null }[]>`
      SELECT project_id FROM tasks
      WHERE id = ${taskId}::uuid AND deleted_at IS NULL
      LIMIT 1
    `;
    return rows[0]?.project_id ?? null;
  }

  /** projectId для общего канала проекта (SEC-11): скрывает конфиденциальные
   *  задачи и задачи ограниченных типов, чтобы их поля не утекли в общий чат. */
  async publicProjectIdOf(taskId: string): Promise<string | null> {
    const rows = await this.prisma.$queryRaw<
      { project_id: string | null; confidential: boolean; type_id: string | null }[]
    >`
      SELECT project_id, confidential, type_id FROM tasks
      WHERE id = ${taskId}::uuid AND deleted_at IS NULL
      LIMIT 1
    `;
    const row = rows[0];
    if (!row?.project_id || row.confidential) return null;
    if (row.type_id) {
      // Fail-closed: без порта каталога нельзя исключить ограниченный тип задачи.
      if (!this.catalog?.restrictedTaskTypeIds) return null;
      const restricted = await this.catalog.restrictedTaskTypeIds();
      if (restricted.includes(row.type_id)) return null;
    }
    return row.project_id;
  }

  async nodeRollups(
    projectId: string,
    actor?: { id: string; permissions: readonly string[] },
    tx?: TransactionClient,
  ): Promise<TaskNodeRollup[]> {
    // Прямые задачи узлов проекта одним GROUP BY (#467). При переданном `actor`
    // (#437) учитываем единую видимость `visibleTasksSql`, чтобы приватные
    // задачи не раскрывали даже счётчик на узле дерева постороннему.
    const visibilityJoin =
      actor && this.viewers
        ? Prisma.sql` AND ${visibleTasksSql(await this.viewers.resolve(actor), 'all', 't')}`
        : Prisma.empty;
    const rows = await (tx ?? this.prisma).$queryRaw<RollupRow[]>`
      SELECT n.id AS node_id,
             COUNT(t.id)::int AS task_count,
             (COUNT(*) FILTER (
               WHERE ws.system_state = 'closed'
                 AND ws.outcome IS DISTINCT FROM 'cancelled'
                 AND ws.outcome IS DISTINCT FROM 'rejected'
             ))::int AS done_count,
             COALESCE(SUM(t.planned_minutes), 0)::int AS planned_minutes,
             COALESCE(SUM(t.spent_minutes), 0)::int AS spent_minutes,
             MIN(t.deadline) FILTER (
               WHERE ws.system_state IN (${Prisma.join(statesOfPhase('open'))})
             ) AS nearest_deadline,
             MAX(t.deadline) AS latest_deadline
      FROM project_nodes n
      LEFT JOIN tasks t ON t.node_id = n.id AND t.deleted_at IS NULL${visibilityJoin}
      LEFT JOIN workflow_stages ws ON ws.id = t.stage_id
      WHERE n.project_id = ${projectId}::uuid
      GROUP BY n.id
    `;
    return rows.map((row) => ({
      nodeId: row.node_id,
      taskCount: row.task_count,
      doneCount: row.done_count,
      plannedMinutes: row.planned_minutes,
      spentMinutes: row.spent_minutes,
      nearestDeadline: row.nearest_deadline?.toISOString() ?? null,
      latestDeadline: row.latest_deadline?.toISOString() ?? null,
    }));
  }

  async hasNodeTasks(projectId: string): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<{ has: boolean }[]>`
      SELECT EXISTS (
        SELECT 1 FROM tasks t
        JOIN project_nodes n ON n.id = t.node_id
        WHERE n.project_id = ${projectId}::uuid AND t.deleted_at IS NULL
      ) AS has
    `;
    return rows[0]?.has === true;
  }

  async taskIdsInNodes(
    projectId: string,
    nodeIds: readonly string[],
    actor?: { id: string; permissions: readonly string[] },
  ): Promise<string[]> {
    if (nodeIds.length === 0) return [];
    // Единая видимость (#437): конфиденциальные задачи и задачи ограниченных
    // типов не раскрываются в move-preview формул даже руководителю проекта.
    const visibilityFilter =
      actor && this.viewers
        ? Prisma.sql`AND ${visibleTasksSql(await this.viewers.resolve(actor), 'all', 'tasks')}`
        : actor
          ? Prisma.sql`AND (
              confidential = false
              OR creator_id = ${actor.id}::uuid
              OR assignee_id = ${actor.id}::uuid
              OR EXISTS (
                SELECT 1 FROM task_participants tp
                WHERE tp.task_id = tasks.id AND tp.user_id = ${actor.id}::uuid
              )
            )`
          : Prisma.empty;
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM tasks
      WHERE project_id = ${projectId}::uuid
        AND deleted_at IS NULL
        AND node_id IN (${Prisma.join(nodeIds.map((id) => Prisma.sql`${id}::uuid`))})
        ${visibilityFilter}
    `;
    return rows.map((row) => row.id);
  }

  /** Идентификаторы всех живых задач проекта для синхронизации очистки уведомлений. */
  async taskIdsOfProject(projectId: string): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM tasks
      WHERE project_id = ${projectId}::uuid
        AND deleted_at IS NULL
    `;
    return rows.map((row) => row.id);
  }

  /** Карта `taskId -> projectId` для батча задач без фильтра `deleted_at`, чтобы закрыть и уведомления по удалённым задачам. */
  async projectIdsOf(taskIds: readonly string[]): Promise<Map<string, string>> {
    const unique = [...new Set(taskIds)];
    if (unique.length === 0) return new Map();
    const rows = await this.prisma.$queryRaw<{ id: string; project_id: string }[]>`
      SELECT id, project_id FROM tasks
      WHERE id = ANY(${unique}::uuid[])
        AND project_id IS NOT NULL
    `;
    return new Map(rows.map((row) => [row.id, row.project_id]));
  }
}
