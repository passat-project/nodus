import { Injectable } from '@nestjs/common';
import {
  Permission,
  type AuthUser,
  type BiBuilderEntitySchemaMeta,
  type ChartPoint,
  type DashboardSourceKind,
  type DrilldownQueryBody,
  type DrilldownResponse,
  type WidgetQueryBody,
  type WidgetQueryResult,
} from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import {
  executeBiBuilderQuery,
  executeBiDrilldown,
} from '../../../core/lists/bi-query-executor.js';
import { buildBiEntitySchema, type BiEntitySqlSpec } from '../../../core/lists/bi-query-sql.js';
import { resolvePeriodBounds } from '../../../core/ports/dashboard-period.js';
import type { DashboardSourceProvider } from '../../../core/ports/dashboard-source.port.js';

const TRANSITIONS_BI_SPEC: BiEntitySqlSpec = {
  entity: 'transitions',
  label: 'Переходы и SLA',
  fromSql: Prisma.sql`
    "transition_records" tr
    LEFT JOIN "workflow_stages" fs ON fs."id" = tr."from_stage_id"
    LEFT JOIN "workflow_stages" ts ON ts."id" = tr."to_stage_id"
    LEFT JOIN "users" u ON u."id" = tr."actor_id"
  `,
  idExpr: Prisma.sql`tr."id"`,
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

/**
 * BI-провайдер модуля `workflows` (#1466, ADR-0058): SLA прохождения стадий
 * (`tasks_avg_stage_hours`), количество возвратов на доработку (`tasks_return_count`)
 * и No-Code конструктор по `transition_records`.
 * RLS: общие агрегаты переходов видны при `task.view_all` / `workflow.manage`, иначе
 * только переходы, совершённые самим актёром или с его участием (I8).
 */
@Injectable()
export class WorkflowsDashboardProvider implements DashboardSourceProvider {
  readonly dashboardSourceKind: DashboardSourceKind = 'workflows';

  constructor(private readonly prisma: PrismaService) {}

  async isAvailable(): Promise<boolean> {
    return true;
  }

  private rbacSql(actor: AuthUser): Prisma.Sql[] {
    const canSeeAll =
      actor.permissions.includes(Permission.TASK_VIEW_ALL) ||
      actor.permissions.includes(Permission.WORKFLOW_MANAGE);
    if (canSeeAll) return [];
    return [
      Prisma.sql`(tr."actor_id" = ${actor.id}::uuid OR tr."participant_id" = ${actor.id}::uuid)`,
    ];
  }

  async execute(query: WidgetQueryBody, actor: AuthUser): Promise<WidgetQueryResult> {
    const generatedAt = new Date().toISOString();
    if (
      query.kind === 'pivot' ||
      query.kind === 'table' ||
      ('builderQuery' in query && query.builderQuery)
    ) {
      return this.executeBuilderQuery(query, actor);
    }
    if (query.kind !== 'kpi' && query.kind !== 'chart') {
      return { status: 'empty', generatedAt, data: null };
    }

    const bounds = resolvePeriodBounds(query.period, new Date(), query.customRange);
    const rbac = this.rbacSql(actor);
    const clauses: Prisma.Sql[] = [
      ...rbac,
      Prisma.sql`tr."entity_kind" = 'task'`,
      ...(bounds.from
        ? [Prisma.sql`tr."created_at" >= ${bounds.from} AND tr."created_at" <= ${bounds.to}`]
        : []),
    ];
    const whereSql = Prisma.join(clauses, ' AND ');

    if (query.metric === 'tasks_return_count') {
      const rows = await this.prisma.$queryRaw<{ cnt: number }[]>`
        SELECT COUNT(*)::int AS cnt
        FROM "transition_records" tr
        WHERE ${whereSql} AND tr."record_kind" = 'return'
      `;
      return {
        status: 'ok',
        generatedAt,
        data: {
          kind: 'kpi',
          value: rows[0]?.cnt ?? 0,
          previousValue: null,
          deltaPercent: null,
        },
      };
    }

    if (query.metric === 'tasks_avg_stage_hours') {
      const rows = await this.prisma.$queryRaw<{ stage_name: string; avg_hours: number }[]>`
        WITH ordered AS (
          SELECT
            tr."entity_id",
            tr."from_stage_id",
            tr."created_at",
            LAG(tr."created_at") OVER (PARTITION BY tr."entity_id" ORDER BY tr."created_at") AS prev_at
          FROM "transition_records" tr
          WHERE ${whereSql}
        )
        SELECT
          COALESCE(ws."name", 'Стадия') AS stage_name,
          ROUND((AVG(EXTRACT(EPOCH FROM (ordered."created_at" - ordered."prev_at")) / 3600.0))::numeric, 1)::float8 AS avg_hours
        FROM ordered
        LEFT JOIN "workflow_stages" ws ON ws."id" = ordered."from_stage_id"
        WHERE ordered."prev_at" IS NOT NULL
        GROUP BY 1
        ORDER BY 2 DESC
        LIMIT 10
      `;
      if (rows.length === 0) return { status: 'empty', generatedAt, data: null };
      const points: ChartPoint[] = rows.map((r) => ({
        key: r.stage_name,
        label: r.stage_name,
        value: Number(r.avg_hours ?? 0),
      }));
      return {
        status: 'ok',
        generatedAt,
        data: { kind: 'chart', unit: 'ч', points },
      };
    }

    return { status: 'empty', generatedAt, data: null };
  }

  async executeBuilderQuery(query: WidgetQueryBody, actor: AuthUser): Promise<WidgetQueryResult> {
    const period = 'period' in query ? query.period : '30d';
    const customRange = 'customRange' in query ? query.customRange : undefined;
    const bounds = resolvePeriodBounds(period, new Date(), customRange);
    return executeBiBuilderQuery(
      this.prisma,
      query,
      TRANSITIONS_BI_SPEC,
      this.rbacSql(actor),
      bounds,
    );
  }

  async drillDown(body: DrilldownQueryBody, actor: AuthUser): Promise<DrilldownResponse> {
    const period = 'period' in body.query ? body.query.period : '30d';
    const customRange = 'customRange' in body.query ? body.query.customRange : undefined;
    const bounds = resolvePeriodBounds(period, new Date(), customRange);
    return executeBiDrilldown(this.prisma, body, TRANSITIONS_BI_SPEC, this.rbacSql(actor), bounds);
  }

  async describeSchema(): Promise<BiBuilderEntitySchemaMeta[]> {
    return [buildBiEntitySchema(TRANSITIONS_BI_SPEC)];
  }
}
