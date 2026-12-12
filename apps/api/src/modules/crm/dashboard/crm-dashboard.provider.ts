import { Injectable } from '@nestjs/common';
import {
  type BiBuilderEntitySchemaMeta,
  type ChartPoint,
  type DashboardSourceKind,
  type DrilldownQueryBody,
  type DrilldownResponse,
  type LeaderboardRow,
  type WidgetQueryBody,
  type WidgetQueryResult,
} from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import {
  executeBiBuilderQuery,
  executeBiDrilldown,
} from '../../../core/lists/bi-query-executor.js';
import { buildBiEntitySchema, type BiEntitySqlSpec } from '../../../core/lists/bi-query-sql.js';
import type { DashboardSourceProvider } from '../../../core/ports/dashboard-source.port.js';

const CRM_BI_SPEC: BiEntitySqlSpec = {
  entity: 'counterparties',
  label: 'Контрагенты (CRM)',
  fromSql: Prisma.sql`"counterparties" cp`,
  idExpr: Prisma.sql`cp."id"`,
  titleExpr: Prisma.sql`cp."short_name"`,
  subtitleExpr: Prisma.sql`COALESCE(cp."unp", '')`,
  dateExpr: Prisma.sql`cp."created_at"`,
  drilldownEntityKind: 'counterparty',
  columns: {
    shortName: {
      key: 'shortName',
      label: 'Краткое название',
      type: 'text',
      expr: Prisma.sql`cp."short_name"`,
      groupable: false,
      aggregatable: false,
    },
    fullName: {
      key: 'fullName',
      label: 'Полное название',
      type: 'text',
      expr: Prisma.sql`cp."full_name"`,
      groupable: false,
      aggregatable: false,
    },
    unp: {
      key: 'unp',
      label: 'УНП',
      type: 'text',
      expr: Prisma.sql`cp."unp"`,
      groupable: false,
      aggregatable: false,
    },
    createdAt: {
      key: 'createdAt',
      label: 'Дата добавления',
      type: 'date',
      expr: Prisma.sql`cp."created_at"`,
      groupable: true,
      aggregatable: false,
    },
  },
};

/**
 * BI-провайдер модуля `crm` (#1466, ADR-0058): топ контрагентов по числу связей
 * (`crm_top_counterparties`) и No-Code конструктор по справочнику контрагентов.
 */
@Injectable()
export class CrmDashboardProvider implements DashboardSourceProvider {
  readonly dashboardSourceKind: DashboardSourceKind = 'crm';

  constructor(
    private readonly prisma: PrismaService,
    private readonly flags: FeatureFlagService,
  ) {}

  async isAvailable(): Promise<boolean> {
    return this.flags.isEnabled('crm');
  }

  async execute(query: WidgetQueryBody): Promise<WidgetQueryResult> {
    const generatedAt = new Date().toISOString();
    if (!(await this.isAvailable())) {
      return { status: 'module_disabled', generatedAt, data: null };
    }
    if (
      query.kind === 'pivot' ||
      query.kind === 'table' ||
      ('builderQuery' in query && query.builderQuery)
    ) {
      return this.executeBuilderQuery(query);
    }
    if (
      (query.kind === 'chart' || query.kind === 'leaderboard') &&
      query.metric === 'crm_top_counterparties'
    ) {
      const limit = query.kind === 'leaderboard' ? query.limit : 10;
      const rows = await this.prisma.$queryRaw<{ id: string; name: string; cnt: number }[]>`
        SELECT cp."id"::text AS id, cp."short_name" AS name, COUNT(u."source_id")::int AS cnt
        FROM "counterparties" cp
        INNER JOIN "counterparty_usages" u ON u."counterparty_id" = cp."id"
        WHERE cp."archived_at" IS NULL
        GROUP BY cp."id", cp."short_name"
        ORDER BY cnt DESC, cp."short_name" ASC
        LIMIT ${limit}
      `;
      if (rows.length === 0) return { status: 'empty', generatedAt, data: null };
      if (query.kind === 'leaderboard') {
        const lb: LeaderboardRow[] = rows.map((r) => ({
          id: r.id,
          label: r.name,
          value: r.cnt,
          linkTo: `/crm/${r.id}`,
        }));
        return { status: 'ok', generatedAt, data: { kind: 'leaderboard', rows: lb } };
      }
      const points: ChartPoint[] = rows.map((r) => ({ key: r.id, label: r.name, value: r.cnt }));
      return {
        status: 'ok',
        generatedAt,
        data: { kind: 'chart', points, total: rows.reduce((a, b) => a + b.cnt, 0) },
      };
    }
    return { status: 'empty', generatedAt, data: null };
  }

  async executeBuilderQuery(query: WidgetQueryBody): Promise<WidgetQueryResult> {
    if (!(await this.isAvailable())) {
      return { status: 'module_disabled', generatedAt: new Date().toISOString(), data: null };
    }
    return executeBiBuilderQuery(
      this.prisma,
      query,
      CRM_BI_SPEC,
      [Prisma.sql`cp."archived_at" IS NULL`],
      null,
    );
  }

  async drillDown(body: DrilldownQueryBody): Promise<DrilldownResponse> {
    if (!(await this.isAvailable())) return { title: 'Контрагенты', items: [], total: 0 };
    return executeBiDrilldown(
      this.prisma,
      body,
      CRM_BI_SPEC,
      [Prisma.sql`cp."archived_at" IS NULL`],
      null,
    );
  }

  async describeSchema(): Promise<BiBuilderEntitySchemaMeta[]> {
    if (!(await this.isAvailable())) return [];
    return [buildBiEntitySchema(CRM_BI_SPEC)];
  }
}
