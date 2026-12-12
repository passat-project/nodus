import {
  Permission,
  type AuthUser,
  type BiBuilderEntitySchemaMeta,
  type DrilldownQueryBody,
  type DrilldownResponse,
  type WidgetQueryBody,
  type WidgetQueryResult,
} from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import type { PrismaService } from '../../../core/database/prisma.service.js';
import {
  executeBiBuilderQuery,
  executeBiDrilldown,
} from '../../../core/lists/bi-query-executor.js';
import {
  buildBiEntitySchema,
  type BiCfDef,
  type BiEntitySqlSpec,
} from '../../../core/lists/bi-query-sql.js';
import { resolvePeriodBounds } from '../../../core/ports/dashboard-period.js';

/** Загружает определения кастомных полей области `task` (для `cf.*` в конструкторе). */
export async function loadTaskCfDefs(prisma: PrismaService): Promise<Map<string, BiCfDef>> {
  const rows = await prisma.fieldDefinition.findMany({
    select: { id: true, name: true, type: true },
    take: 200,
  });
  return new Map(
    rows.map((r) => [r.id, { id: r.id, name: r.name, type: r.type as BiCfDef['type'] }]),
  );
}

/** SQL-спецификация сущности `tasks` для No-Code BI-конструктора и Drill-down. */
export function buildTasksSqlSpec(cfDefs: ReadonlyMap<string, BiCfDef>): BiEntitySqlSpec {
  return {
    entity: 'tasks',
    label: 'Задачи',
    fromSql: Prisma.sql`"tasks" t LEFT JOIN "users" u_ass ON u_ass."id" = t."assignee_id"`,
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
        expr: Prisma.sql`t."project_id"`,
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
        expr: Prisma.sql`COALESCE(t."spent_minutes", 0)`,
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
  };
}

/** SQL-спецификация сущности `time_entries` для No-Code BI-конструктора и Pivot. */
export function buildTimeEntriesSqlSpec(): BiEntitySqlSpec {
  return {
    entity: 'time_entries',
    label: 'Трудозатраты',
    fromSql: Prisma.sql`
      "time_entries" te
      LEFT JOIN "tasks" t ON t."id" = te."task_id"
      LEFT JOIN "users" u ON u."id" = te."user_id"
      LEFT JOIN "departments" d ON d."id" = u."department_id"
    `,
    idExpr: Prisma.sql`te."id"`,
    titleExpr: Prisma.sql`COALESCE(t."title", 'Списание времени')`,
    subtitleExpr: Prisma.sql`COALESCE(u."display_name", '')`,
    dateExpr: Prisma.sql`te."date"`,
    drilldownEntityKind: 'task',
    columns: {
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
        expr: Prisma.sql`COALESCE(te."project_id", t."project_id")`,
        groupable: true,
        aggregatable: false,
      },
      date: {
        key: 'date',
        label: 'Дата',
        type: 'date',
        expr: Prisma.sql`te."date"`,
        groupable: true,
        aggregatable: false,
      },
      minutes: {
        key: 'minutes',
        label: 'Часы',
        type: 'number',
        expr: Prisma.sql`te."minutes"`,
        groupable: false,
        aggregatable: true,
        scaleDivisor: 60,
      },
    },
  };
}

/** Строит SQL-предикат видимости задач для актёра поверх `tasks` с алиасом `t` (I8). */
export async function buildTasksRbacSql(
  prisma: PrismaService,
  actor: AuthUser,
  visibleTaskWhere: Prisma.TaskWhereInput,
  scopeProjectIds: string[] | null,
): Promise<Prisma.Sql[]> {
  const parts: Prisma.Sql[] = [Prisma.sql`t."deleted_at" IS NULL`];
  if (scopeProjectIds !== null) {
    if (scopeProjectIds.length === 0) {
      parts.push(Prisma.sql`false`);
      return parts;
    }
    parts.push(Prisma.sql`t."project_id" = ANY(${scopeProjectIds}::uuid[])`);
  }
  // Для пользователя без `task.view_all` — строгий набор видимых задач через Prisma-оракул видимости.
  if (!actor.permissions.includes(Permission.TASK_VIEW_ALL)) {
    const visibleIds = await prisma.task.findMany({
      where: visibleTaskWhere,
      select: { id: true },
      take: 5000,
    });
    if (visibleIds.length === 0) {
      parts.push(Prisma.sql`false`);
    } else {
      const ids = visibleIds.map((r) => r.id);
      parts.push(Prisma.sql`t."id" = ANY(${ids}::uuid[])`);
    }
  } else {
    // Даже при `task.view_all` конфиденциальные задачи видны ТОЛЬКО участникам (Р5 #461).
    parts.push(Prisma.sql`(
      t."confidential" = false
      OR t."creator_id" = ${actor.id}::uuid
      OR t."assignee_id" = ${actor.id}::uuid
      OR EXISTS (
        SELECT 1 FROM "task_participants" tp
        WHERE tp."task_id" = t."id" AND tp."user_id" = ${actor.id}::uuid
      )
    )`);
  }
  return parts;
}

/** Выполняет No-Code BI-конструктор для `tasks` и `time_entries`. */
export async function executeTasksBuilder(
  prisma: PrismaService,
  query: WidgetQueryBody,
  actor: AuthUser,
  visibleTaskWhere: Prisma.TaskWhereInput,
  scopeProjectIds: string[] | null,
): Promise<WidgetQueryResult> {
  const bq =
    query.kind === 'pivot' || query.kind === 'table'
      ? query.builderQuery
      : 'builderQuery' in query
        ? query.builderQuery
        : undefined;
  const period = 'period' in query ? query.period : '30d';
  const customRange = 'customRange' in query ? query.customRange : undefined;
  const bounds = resolvePeriodBounds(period, new Date(), customRange);
  const rbacSql = await buildTasksRbacSql(prisma, actor, visibleTaskWhere, scopeProjectIds);

  if (bq?.entity === 'time_entries') {
    const spec = buildTimeEntriesSqlSpec();
    const teRbac = [
      Prisma.sql`(te."method" = 'manual' OR te."ended_at" IS NOT NULL)`,
      ...(scopeProjectIds !== null
        ? scopeProjectIds.length === 0
          ? [Prisma.sql`false`]
          : [
              Prisma.sql`COALESCE(te."project_id", t."project_id") = ANY(${scopeProjectIds}::uuid[])`,
            ]
        : []),
      ...rbacSql.map((cond) => Prisma.sql`(te."task_id" IS NULL OR (${cond}))`),
    ];
    return executeBiBuilderQuery(prisma, query, spec, teRbac, bounds);
  }

  const cfDefs = await loadTaskCfDefs(prisma);
  const spec = buildTasksSqlSpec(cfDefs);
  return executeBiBuilderQuery(prisma, query, spec, rbacSql, bounds);
}

/** Выполняет Drill-down («Показать записи») для виджетов модуля `tasks`. */
export async function executeTasksDrilldown(
  prisma: PrismaService,
  body: DrilldownQueryBody,
  actor: AuthUser,
  visibleTaskWhere: Prisma.TaskWhereInput,
  scopeProjectIds: string[] | null,
): Promise<DrilldownResponse> {
  const cfDefs = await loadTaskCfDefs(prisma);
  const spec = buildTasksSqlSpec(cfDefs);
  const rbacSql = await buildTasksRbacSql(prisma, actor, visibleTaskWhere, scopeProjectIds);
  const period = 'period' in body.query ? body.query.period : '30d';
  const customRange = 'customRange' in body.query ? body.query.customRange : undefined;
  const bounds = resolvePeriodBounds(period, new Date(), customRange);
  const extra: Prisma.Sql[] = [];
  if (body.dimension === 'taskStatus' && body.bucketKey) {
    extra.push(Prisma.sql`t."system_state" = ${body.bucketKey}`);
  } else if (body.dimension === 'taskPriority' && body.bucketKey) {
    extra.push(Prisma.sql`t."priority" = ${body.bucketKey}`);
  } else if (body.dimension === 'userId' && body.bucketKey) {
    extra.push(Prisma.sql`t."assignee_id"::text = ${body.bucketKey}`);
  } else if (body.dimension === 'projectId' && body.bucketKey) {
    extra.push(Prisma.sql`t."project_id"::text = ${body.bucketKey}`);
  }
  return executeBiDrilldown(prisma, body, spec, rbacSql, bounds, extra);
}

/** Схемы сущностей `tasks` и `time_entries` для No-Code BI-конструктора. */
export async function describeTasksSchemas(
  prisma: PrismaService,
): Promise<BiBuilderEntitySchemaMeta[]> {
  const cfDefs = await loadTaskCfDefs(prisma);
  return [
    buildBiEntitySchema(buildTasksSqlSpec(cfDefs)),
    buildBiEntitySchema(buildTimeEntriesSqlSpec()),
  ];
}
