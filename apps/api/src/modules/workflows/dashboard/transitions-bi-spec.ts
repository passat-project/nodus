import { Prisma } from '../../../generated/prisma/client.js';
import type { BiEntitySqlSpec } from '../../../core/lists/bi-query-sql.js';

/** SQL-спецификация сущности `transitions` («Переходы и SLA») для BI-конструктора и Drill-down. */
export const TRANSITIONS_BI_SPEC: BiEntitySqlSpec = {
  entity: 'transitions',
  label: 'Переходы и SLA',
  fromSql: Prisma.sql`
    "transition_records" tr
    LEFT JOIN "workflow_stages" fs ON fs."id" = tr."from_stage_id"
    LEFT JOIN "workflow_stages" ts ON ts."id" = tr."to_stage_id"
    LEFT JOIN "users" u ON u."id" = tr."actor_id"
  `,
  // Уникальный ключ строки перехода — `tr.id` (для COUNT и table), переход из drill-down — `entity_id`.
  idExpr: Prisma.sql`tr."id"`,
  drilldownIdExpr: Prisma.sql`tr."entity_id"`,
  titleExpr: Prisma.sql`COALESCE(fs."name", 'Старт') || ' → ' || COALESCE(ts."name", 'Стадия')`,
  subtitleExpr: Prisma.sql`COALESCE(u."display_name", 'Система')`,
  dateExpr: Prisma.sql`tr."created_at"`,
  drilldownEntityKind: 'task',
  columns: {
    entityKind: {
      key: 'entityKind',
      label: 'Тип сущности',
      type: 'enum',
      expr: Prisma.sql`tr."entity_kind"`,
      groupable: true,
      aggregatable: false,
    },
    recordKind: {
      key: 'recordKind',
      label: 'Вид события',
      type: 'enum',
      expr: Prisma.sql`tr."record_kind"`,
      groupable: true,
      aggregatable: false,
    },
    fromStageId: {
      key: 'fromStageId',
      label: 'Из стадии',
      type: 'enum',
      expr: Prisma.sql`tr."from_stage_id"`,
      labelExpr: Prisma.sql`COALESCE(fs."name", 'Стадия')`,
      groupable: true,
      aggregatable: false,
    },
    toStageId: {
      key: 'toStageId',
      label: 'В стадию',
      type: 'enum',
      expr: Prisma.sql`tr."to_stage_id"`,
      labelExpr: Prisma.sql`COALESCE(ts."name", 'Стадия')`,
      groupable: true,
      aggregatable: false,
    },
    actorId: {
      key: 'actorId',
      label: 'Кто выполнил',
      type: 'user',
      expr: Prisma.sql`tr."actor_id"`,
      labelExpr: Prisma.sql`COALESCE(u."display_name", 'Система')`,
      groupable: true,
      aggregatable: false,
    },
    createdAt: {
      key: 'createdAt',
      label: 'Дата перехода',
      type: 'date',
      expr: Prisma.sql`tr."created_at"`,
      groupable: true,
      aggregatable: false,
    },
  },
};
