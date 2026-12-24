import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  type AuthUser,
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
import {
  buildBiEntitySchema,
  runWithBiTimeout,
  type BiEntitySqlSpec,
} from '../../../core/lists/bi-query-sql.js';
import { resolvePeriodBounds } from '../../../core/ports/dashboard-period.js';
import type { DashboardSourceProvider } from '../../../core/ports/dashboard-source.port.js';
import {
  LETTER_VISIBILITY_READER,
  type LetterVisibilityReader,
} from '../../correspondence/ports/letter-visibility.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';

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
 * BI-провайдер модуля `crm` (#1466, ADR-0058): топ контрагентов по числу видимых связей
 * (`crm_top_counterparties`) и No-Code конструктор по справочнику контрагентов.
 * Скрытые конфиденциальные письма и секретные проекты исключаются (SEC-20, I8).
 */
@Injectable()
export class CrmDashboardProvider implements DashboardSourceProvider {
  readonly dashboardSourceKind: DashboardSourceKind = 'crm';

  constructor(
    private readonly prisma: PrismaService,
    private readonly flags: FeatureFlagService,
    @Optional() @Inject(LETTER_VISIBILITY_READER) private readonly letters?: LetterVisibilityReader,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
  ) {}

  async isAvailable(): Promise<boolean> {
    return this.flags.isEnabled('crm');
  }

  async execute(query: WidgetQueryBody, actor: AuthUser): Promise<WidgetQueryResult> {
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
      const rows = await this.computeVisibleTopCounterparties(actor, limit);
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

  /** Считает топ контрагентов только по видимым актёру письмам и проектам (SEC-20, I8). */
  private async computeVisibleTopCounterparties(
    actor: AuthUser,
    limit: number,
  ): Promise<{ id: string; name: string; cnt: number }[]> {
    // Ограничиваем объём последних связей и держим жёсткий BI-таймаут 5с против OOM/перегруза пула.
    const usages = await runWithBiTimeout(
      this.prisma,
      (tx) =>
        tx.$queryRaw<{ cp_id: string; cp_name: string; source_kind: string; source_id: string }[]>`
        SELECT
          cp."id"::text AS cp_id,
          cp."short_name" AS cp_name,
          u."source_kind" AS source_kind,
          u."source_id"::text AS source_id
        FROM "counterparties" cp
        INNER JOIN "counterparty_usages" u ON u."counterparty_id" = cp."id"
        WHERE cp."archived_at" IS NULL
        ORDER BY u."created_at" DESC
        LIMIT 20000
      `,
    );
    if (usages.length === 0) return [];

    const letterIds = [
      ...new Set(usages.filter((u) => u.source_kind === 'letter').map((u) => u.source_id)),
    ];
    const hasProjects = usages.some((u) => u.source_kind === 'project');

    const correspondenceEnabled =
      letterIds.length > 0 ? await this.flags.isEnabled('correspondence') : false;
    const visibleLetters =
      correspondenceEnabled && letterIds.length > 0 && this.letters ? new Set<string>() : null;
    if (visibleLetters && this.letters) {
      // Чанкуем по 5000 UUID, чтобы не превышать предел bind-параметров PostgreSQL.
      for (let i = 0; i < letterIds.length; i += 5000) {
        const vis = await this.letters.visibleLetterIds(letterIds.slice(i, i + 5000), actor);
        for (const id of vis) visibleLetters.add(id);
      }
    }
    const projectScope =
      hasProjects && this.projects
        ? await (this.projects.freshViewScopeFor
            ? this.projects.freshViewScopeFor({ id: actor.id, permissions: actor.permissions })
            : this.projects.viewScopeFor({ id: actor.id, permissions: actor.permissions }))
        : null;
    // Allowlist видимых проектов (fail-closed, включая случай отключённого модуля projects, I10).
    const visibleProjects = new Set(projectScope?.visibleProjectIds ?? []);

    const counts = new Map<string, { id: string; name: string; cnt: number }>();
    for (const u of usages) {
      if (u.source_kind === 'letter') {
        // Fail-closed: при отключённой корреспонденции, без read-порта или для скрытого письма не считаем связь.
        if (!correspondenceEnabled || !visibleLetters || !visibleLetters.has(u.source_id)) continue;
      } else if (u.source_kind === 'project') {
        if (!projectScope || !visibleProjects.has(u.source_id)) continue;
      } else {
        // Fail-closed для неизвестных типов связей без явной проверки доступа (I8).
        continue;
      }
      const prev = counts.get(u.cp_id);
      if (prev) prev.cnt += 1;
      else counts.set(u.cp_id, { id: u.cp_id, name: u.cp_name, cnt: 1 });
    }

    return [...counts.values()]
      .sort((a, b) => b.cnt - a.cnt || a.name.localeCompare(b.name, 'ru'))
      .slice(0, limit);
  }

  async executeBuilderQuery(query: WidgetQueryBody): Promise<WidgetQueryResult> {
    if (!(await this.isAvailable())) {
      return { status: 'module_disabled', generatedAt: new Date().toISOString(), data: null };
    }
    const period = 'period' in query ? query.period : 'all';
    const customRange = 'customRange' in query ? query.customRange : undefined;
    const bounds = resolvePeriodBounds(period, new Date(), customRange);
    return executeBiBuilderQuery(
      this.prisma,
      query,
      CRM_BI_SPEC,
      [Prisma.sql`cp."archived_at" IS NULL`],
      bounds,
    );
  }

  async drillDown(body: DrilldownQueryBody): Promise<DrilldownResponse> {
    if (!(await this.isAvailable())) return { title: 'Контрагенты', items: [], total: 0 };
    const period = 'period' in body.query ? body.query.period : 'all';
    const customRange = 'customRange' in body.query ? body.query.customRange : undefined;
    const bounds = resolvePeriodBounds(period, new Date(), customRange);
    return executeBiDrilldown(
      this.prisma,
      body,
      CRM_BI_SPEC,
      [Prisma.sql`cp."archived_at" IS NULL`],
      bounds,
    );
  }

  async describeSchema(): Promise<BiBuilderEntitySchemaMeta[]> {
    if (!(await this.isAvailable())) return [];
    return [buildBiEntitySchema(CRM_BI_SPEC)];
  }
}
