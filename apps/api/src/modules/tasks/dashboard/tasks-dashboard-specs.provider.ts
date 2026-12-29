import { Permission } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import type { PrismaService } from '../../../core/database/prisma.service.js';
import { toBiCfDef } from '../../../core/lists/bi-query-multi-split.js';
import type { BiCfDef, BiEntitySqlSpec } from '../../../core/lists/bi-query-sql.js';
import type { Viewer } from '../access/task-visibility.js';
import { effectiveTimeEntryMinutesSql } from './tasks-dashboard-live-time.provider.js';

/** Контекст 4-уровневой RLS для маскировки `tasks.spent_minutes` в BI-конструкторе (#1843). */
export interface TaskSpentRlsContext {
  readonly viewer: Viewer;
  readonly supervisedProjectIds: readonly string[];
  readonly personalOnly: boolean;
}

/** Строит SQL-выражение `spent_minutes` задачи с 4-уровневой RLS и живым вкладом открытых таймеров (#1843, #1974, I8). */
function buildSafeSpentMinutesExpr(timeRls?: TaskSpentRlsContext): Prisma.Sql {
  const openSumExpr = Prisma.sql`COALESCE((SELECT SUM(${effectiveTimeEntryMinutesSql('te_open')}) FROM "time_entries" te_open WHERE te_open."task_id" = t."id" AND te_open."method" = 'timer' AND te_open."ended_at" IS NULL), 0)`;
  const fullSpentExpr = Prisma.sql`(COALESCE(t."spent_minutes", 0) + ${openSumExpr})`;
  if (
    !timeRls ||
    (!timeRls.personalOnly && timeRls.viewer.permissions.includes(Permission.TASK_VIEW_ALL))
  ) {
    return fullSpentExpr;
  }
  const { viewer, supervisedProjectIds, personalOnly } = timeRls;
  const userPredicate = personalOnly
    ? Prisma.sql`te_rls."user_id" = ${viewer.id}::uuid`
    : Prisma.sql`te_rls."user_id" = ANY(${[viewer.id, ...viewer.subordinateIds]}::uuid[])`;
  const subQuery = Prisma.sql`COALESCE((SELECT SUM(${effectiveTimeEntryMinutesSql('te_rls')}) FROM "time_entries" te_rls WHERE te_rls."task_id" = t."id" AND ${userPredicate}), 0)`;
  if (!personalOnly && supervisedProjectIds.length > 0) {
    return Prisma.sql`CASE WHEN t."project_id" = ANY(${[...supervisedProjectIds]}::uuid[]) THEN ${fullSpentExpr} ELSE ${subQuery} END`;
  }
  return subQuery;
}

/** Загружает определения кастомных полей области `task` (для `cf.*` в конструкторе, включая `settings.multiple`). */
export async function loadTaskCfDefs(prisma: PrismaService): Promise<Map<string, BiCfDef>> {
  const rows = await prisma.fieldDefinition.findMany({
    select: { id: true, name: true, type: true, settings: true },
    orderBy: { sortOrder: 'asc' },
    take: 1000,
  });
  return new Map(rows.map((r) => [r.id, toBiCfDef(r)]));
}

/** SQL-спецификация сущности `tasks` для No-Code BI-конструктора и Drill-down. */
export function buildTasksSqlSpec(
  cfDefs: ReadonlyMap<string, BiCfDef>,
  hiddenProjectIds: readonly string[],
  timeRls?: TaskSpentRlsContext,
): BiEntitySqlSpec {
  // Маскируем `project_id` скрытого проекта в `NULL` для точечных внешних участников задач (#1794, I8).
  const safeProjectIdExpr =
    hiddenProjectIds.length > 0
      ? Prisma.sql`CASE WHEN t."project_id" = ANY(${[...hiddenProjectIds]}::uuid[]) THEN NULL ELSE t."project_id" END`
      : Prisma.sql`t."project_id"`;
  return {
    entity: 'tasks',
    label: 'Задачи',
    fromSql: Prisma.sql`"tasks" t
      LEFT JOIN "users" u_ass ON u_ass."id" = t."assignee_id"
      LEFT JOIN "users" u_cr ON u_cr."id" = t."creator_id"
      LEFT JOIN "departments" d_cr ON d_cr."id" = u_cr."department_id"
      LEFT JOIN "projects" pr ON pr."id" = ${safeProjectIdExpr}
      LEFT JOIN "process_types" pt ON pt."id" = t."type_id"
      LEFT JOIN "workflow_stages" ws ON ws."id" = t."stage_id"`,
    idExpr: Prisma.sql`t."id"`,
    titleExpr: Prisma.sql`t."title"`,
    subtitleExpr: Prisma.sql`COALESCE(u_ass."display_name", '')`,
    dateExpr: Prisma.sql`t."created_at"`,
    drilldownEntityKind: 'task',
    columns: {
      title: {
        key: 'title',
        label: 'Название',
        type: 'text',
        expr: Prisma.sql`t."title"`,
        groupable: false,
        aggregatable: false,
      },
      typeId: {
        key: 'typeId',
        label: 'Тип задачи',
        type: 'type',
        expr: Prisma.sql`t."type_id"`,
        labelExpr: Prisma.sql`COALESCE(pt."name", '')`,
        groupable: true,
        aggregatable: false,
      },
      stageId: {
        key: 'stageId',
        label: 'Этап маршрута',
        type: 'stage',
        expr: Prisma.sql`t."stage_id"`,
        labelExpr: Prisma.sql`COALESCE(ws."name", '')`,
        groupable: true,
        aggregatable: false,
      },
      stageOutcome: {
        key: 'stageOutcome',
        label: 'Итог этапа',
        type: 'enum',
        expr: Prisma.sql`ws."outcome"`,
        labelExpr: Prisma.sql`CASE ws."outcome" WHEN 'success' THEN 'Успешно' WHEN 'rejected' THEN 'Отклонена' WHEN 'cancelled' THEN 'Отменена' ELSE 'В работе' END`,
        groupable: true,
        aggregatable: false,
      },
      status: {
        key: 'status',
        label: 'Статус',
        type: 'enum',
        expr: Prisma.sql`t."system_state"`,
        groupable: true,
        aggregatable: false,
      },
      priority: {
        key: 'priority',
        label: 'Приоритет',
        type: 'enum',
        expr: Prisma.sql`t."priority"`,
        groupable: true,
        aggregatable: false,
      },
      creator: {
        key: 'creator',
        label: 'Постановщик',
        type: 'user',
        expr: Prisma.sql`t."creator_id"`,
        labelExpr: Prisma.sql`COALESCE(u_cr."display_name", 'Не указан')`,
        groupable: true,
        aggregatable: false,
      },
      creatorDepartment: {
        key: 'creatorDepartment',
        label: 'Подразделение постановщика',
        type: 'department',
        expr: Prisma.sql`u_cr."department_id"`,
        labelExpr: Prisma.sql`COALESCE(d_cr."name", 'Без подразделения')`,
        groupable: true,
        aggregatable: false,
      },
      assignee: {
        key: 'assignee',
        label: 'Исполнитель',
        type: 'user',
        expr: Prisma.sql`t."assignee_id"`,
        labelExpr: Prisma.sql`COALESCE(u_ass."display_name", 'Не назначен')`,
        groupable: true,
        aggregatable: false,
      },
      projectId: {
        key: 'projectId',
        label: 'Проект',
        type: 'project',
        expr: safeProjectIdExpr,
        labelExpr: Prisma.sql`COALESCE(pr."name", 'Без проекта')`,
        groupable: true,
        aggregatable: false,
      },
      plannedHours: {
        key: 'plannedHours',
        label: 'План (ч)',
        type: 'number',
        expr: Prisma.sql`COALESCE(t."planned_minutes", 0)`,
        groupable: false,
        aggregatable: true,
        scaleDivisor: 60,
      },
      spentHours: {
        key: 'spentHours',
        label: 'Факт (ч)',
        type: 'number',
        expr: buildSafeSpentMinutesExpr(timeRls),
        groupable: false,
        aggregatable: true,
        scaleDivisor: 60,
      },
      deadline: {
        key: 'deadline',
        label: 'Срок',
        type: 'date',
        expr: Prisma.sql`t."deadline"`,
        groupable: true,
        aggregatable: false,
      },
      createdAt: {
        key: 'createdAt',
        label: 'Дата создания',
        type: 'date',
        expr: Prisma.sql`t."created_at"`,
        groupable: true,
        aggregatable: false,
      },
    },
    cfColumn: Prisma.sql`t."custom_fields"`,
    cfDefs,
    hiddenProjectIds,
  };
}

/** SQL-спецификация сущности `time_entries` для No-Code BI-конструктора, Pivot и журнала списаний (#1843). */
export function buildTimeEntriesSqlSpec(hiddenProjectIds: readonly string[] = []): BiEntitySqlSpec {
  // Маскируем `project_id` скрытого проекта для внешних участников задачи (#1794, I8).
  const safeProjectIdExpr =
    hiddenProjectIds.length > 0
      ? Prisma.sql`CASE WHEN COALESCE(te."project_id", t."project_id") = ANY(${[...hiddenProjectIds]}::uuid[]) THEN NULL ELSE COALESCE(te."project_id", t."project_id") END`
      : Prisma.sql`COALESCE(te."project_id", t."project_id")`;
  return {
    entity: 'time_entries',
    label: 'Трудозатраты',
    fromSql: Prisma.sql`
      "time_entries" te
      LEFT JOIN "tasks" t ON t."id" = te."task_id"
      LEFT JOIN "process_types" pt ON pt."id" = t."type_id"
      LEFT JOIN "users" u ON u."id" = te."user_id"
      LEFT JOIN "departments" d ON d."id" = u."department_id"
      LEFT JOIN "projects" pr ON pr."id" = ${safeProjectIdExpr}
    `,
    idExpr: Prisma.sql`te."id"`,
    drilldownIdExpr: Prisma.sql`t."id"`,
    titleExpr: Prisma.sql`COALESCE(t."title", 'Списание времени')`,
    subtitleExpr: Prisma.sql`COALESCE(u."display_name", '')`,
    dateExpr: Prisma.sql`te."date"`,
    dateOnly: true,
    drilldownEntityKind: 'task',
    columns: {
      taskId: {
        key: 'taskId',
        label: 'Задача',
        type: 'text',
        expr: Prisma.sql`te."task_id"`,
        labelExpr: Prisma.sql`COALESCE(t."title", 'Без задачи')`,
        groupable: true,
        aggregatable: false,
      },
      status: {
        key: 'status',
        label: 'Статус задачи',
        type: 'enum',
        expr: Prisma.sql`t."system_state"`,
        labelExpr: Prisma.sql`CASE t."system_state" WHEN 'backlog' THEN 'Бэклог' WHEN 'active' THEN 'В работе' WHEN 'paused' THEN 'На паузе' WHEN 'done' THEN 'На утверждении' WHEN 'closed' THEN 'Завершена' ELSE 'Без задачи' END`,
        groupable: true,
        aggregatable: false,
      },
      typeId: {
        key: 'typeId',
        label: 'Тип задачи',
        type: 'type',
        expr: Prisma.sql`t."type_id"`,
        labelExpr: Prisma.sql`COALESCE(pt."name", 'Без типа')`,
        groupable: true,
        aggregatable: false,
      },
      userId: {
        key: 'userId',
        label: 'Сотрудник',
        type: 'user',
        expr: Prisma.sql`te."user_id"`,
        labelExpr: Prisma.sql`COALESCE(u."display_name", 'Сотрудник')`,
        groupable: true,
        aggregatable: false,
      },
      departmentId: {
        key: 'departmentId',
        label: 'Подразделение',
        type: 'department',
        expr: Prisma.sql`u."department_id"`,
        labelExpr: Prisma.sql`COALESCE(d."name", 'Без подразделения')`,
        groupable: true,
        aggregatable: false,
      },
      projectId: {
        key: 'projectId',
        label: 'Проект',
        type: 'project',
        expr: safeProjectIdExpr,
        labelExpr: Prisma.sql`COALESCE(pr."name", 'Без проекта')`,
        groupable: true,
        aggregatable: false,
      },
      date: {
        key: 'date',
        label: 'Дата',
        type: 'date',
        expr: Prisma.sql`te."date"`,
        labelExpr: Prisma.sql`to_char(te."date", 'DD.MM.YYYY')`,
        groupable: true,
        aggregatable: false,
      },
      minutes: {
        key: 'minutes',
        label: 'Часы',
        type: 'number',
        expr: effectiveTimeEntryMinutesSql('te'),
        labelExpr: Prisma.sql`ROUND(((${effectiveTimeEntryMinutesSql('te')})::numeric / 60.0), 2) || ' ч'`,
        groupable: false,
        aggregatable: true,
        scaleDivisor: 60,
      },
      comment: {
        key: 'comment',
        label: 'Комментарий',
        type: 'text',
        expr: Prisma.sql`COALESCE(te."comment", '')`,
        groupable: false,
        aggregatable: false,
      },
    },
    hiddenProjectIds,
  };
}
