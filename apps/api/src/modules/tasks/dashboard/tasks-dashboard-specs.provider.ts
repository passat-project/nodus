import { Prisma } from '../../../generated/prisma/client.js';
import type { PrismaService } from '../../../core/database/prisma.service.js';
import type { BiCfDef, BiEntitySqlSpec } from '../../../core/lists/bi-query-sql.js';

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
