import {
  ADMIN_ROLE_CODE,
  Permission,
  isTypeVisible,
  normalizeTypeConfig,
  type AuthUser,
  type TypeAccessSubject,
} from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import type { PrismaService } from '../../../core/database/prisma.service.js';
import type { BiCfDef, BiEntitySqlSpec } from '../../../core/lists/bi-query-sql.js';
import type { RoleMembershipReader } from '../../../core/ports/role-membership.port.js';

/**
 * Загружает архивные типы задач (`archivedAt != null`), видимые пользователю по `config.access.view`
 * (W3-29): `stagesCatalog` возвращает только живые типы (`list('exclude')`), из-за чего задачи
 * архивных видимых типов иначе отсекались бы гейтом `visibleTypeIds` в дашборде.
 */
export async function loadArchivedVisibleTaskTypes(
  prisma: PrismaService,
  actor: AuthUser,
  membership?: RoleMembershipReader,
): Promise<{ id: string; name: string }[]> {
  if (typeof prisma.processType?.findMany !== 'function') return [];
  const archived = await prisma.processType.findMany({
    where: { category: 'task', archivedAt: { not: null } },
    select: { id: true, name: true, config: true, creatable: true },
  });
  if (archived.length === 0) return [];
  if (actor.permissions.includes(Permission.WORKFLOW_MANAGE)) {
    return archived.map((row) => ({ id: row.id, name: row.name }));
  }
  const roles = membership ? await membership.effectiveRoles(actor.id) : [];
  const subject: TypeAccessSubject = {
    roleIds: roles.map((r) => r.id),
    isAdmin: roles.some((r) => r.code === ADMIN_ROLE_CODE),
  };
  return archived
    .filter((row) =>
      isTypeVisible({ config: normalizeTypeConfig(row.config), creatable: row.creatable }, subject),
    )
    .map((row) => ({ id: row.id, name: row.name }));
}

/** Загружает определения кастомных полей области `task` (для `cf.*` в конструкторе). */
export async function loadTaskCfDefs(prisma: PrismaService): Promise<Map<string, BiCfDef>> {
  const rows = await prisma.fieldDefinition.findMany({
    select: { id: true, name: true, type: true },
    orderBy: { sortOrder: 'asc' },
    take: 1000,
  });
  return new Map(
    rows.map((r) => [r.id, { id: r.id, name: r.name, type: r.type as BiCfDef['type'] }]),
  );
}

/** SQL-спецификация сущности `tasks` для No-Code BI-конструктора и Drill-down. */
export function buildTasksSqlSpec(
  cfDefs: ReadonlyMap<string, BiCfDef>,
  hiddenProjectIds: readonly string[],
): BiEntitySqlSpec {
  return {
    entity: 'tasks',
    label: 'Задачи',
    fromSql: Prisma.sql`"tasks" t
      LEFT JOIN "users" u_ass ON u_ass."id" = t."assignee_id"
      LEFT JOIN "users" u_cr ON u_cr."id" = t."creator_id"
      LEFT JOIN "departments" d_cr ON d_cr."id" = u_cr."department_id"
      LEFT JOIN "projects" pr ON pr."id" = t."project_id"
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
        expr: Prisma.sql`t."project_id"`,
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
    hiddenProjectIds,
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
      LEFT JOIN "projects" pr ON pr."id" = COALESCE(te."project_id", t."project_id")
    `,
    idExpr: Prisma.sql`te."id"`,
    drilldownIdExpr: Prisma.sql`t."id"`,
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
        labelExpr: Prisma.sql`COALESCE(pr."name", 'Без проекта')`,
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
