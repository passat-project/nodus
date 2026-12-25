import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ABSENCE_TYPES,
  Permission,
  ui,
  type AuthUser,
  type BiBuilderEntitySchemaMeta,
  type ChartPoint,
  type DashboardAbsenceItem,
  type DashboardSourceKind,
  type DrilldownQueryBody,
  type DrilldownResponse,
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
import { resolvePeriodBounds } from '../../../core/ports/dashboard-period.js';
import type { DashboardSourceProvider } from '../../../core/ports/dashboard-source.port.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { companyDate } from '../../../core/time/company-time.js';
import { AbsenceAccessService, type AbsenceScope } from '../absence-access.service.js';
import { AbsencesQueryService } from '../absences-query.service.js';

/** Причины отсутствий с ограниченной видимостью (#1097: постороннему показываются как `'other'`). */
const RESTRICTED_ABSENCE_TYPES = Object.entries(ABSENCE_TYPES)
  .filter(([, meta]) => meta.restricted)
  .map(([key]) => key);

/** Строит SQL-выражение публичной причины отсутствия с учётом области видимости актёра (I8). */
function buildPublicTypeSql(scope: AbsenceScope): Prisma.Sql {
  if (scope.all || RESTRICTED_ABSENCE_TYPES.length === 0) {
    return Prisma.sql`a."type"`;
  }
  const allowedUserIds = [scope.actorId, ...scope.subordinateIds];
  return Prisma.sql`CASE
    WHEN a."type" = ANY(${RESTRICTED_ABSENCE_TYPES}::text[])
      AND NOT (a."user_id" = ANY(${allowedUserIds}::uuid[]))
    THEN 'other'
    ELSE a."type"
  END`;
}

/** Строит SQL-спецификацию сущности `absences` с маскировкой приватных причин под конкретного зрителя. */
function buildAbsencesBiSpec(scope?: AbsenceScope): BiEntitySqlSpec {
  const typeExpr = scope ? buildPublicTypeSql(scope) : Prisma.sql`a."type"`;
  return {
    entity: 'absences',
    label: 'Отсутствия',
    fromSql: Prisma.sql`
      "absences" a
      LEFT JOIN "users" u ON u."id" = a."user_id"
      LEFT JOIN "departments" d ON d."id" = u."department_id"
    `,
    idExpr: Prisma.sql`a."id"`,
    drilldownIdExpr: Prisma.sql`a."user_id"`,
    titleExpr: Prisma.sql`COALESCE(u."display_name", 'Сотрудник')`,
    subtitleExpr: typeExpr,
    dateExpr: Prisma.sql`a."start_date"`,
    drilldownEntityKind: 'user',
    columns: {
      type: {
        key: 'type',
        label: 'Причина',
        type: 'enum',
        expr: typeExpr,
        groupable: true,
        aggregatable: false,
      },
      userId: {
        key: 'userId',
        label: 'Сотрудник',
        type: 'user',
        expr: Prisma.sql`a."user_id"`,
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
      startDate: {
        key: 'startDate',
        label: 'Дата начала',
        type: 'date',
        expr: Prisma.sql`a."start_date"`,
        groupable: true,
        aggregatable: false,
      },
    },
  };
}

/**
 * BI-провайдер модуля `absences` (#1201, ADR-0058): «Кого нет сегодня»,
 * счётчик отсутствующих и распределение по причинам. Полностью переиспользует
 * `AbsencesQueryService.current(actor)`, сохраняя приватность закрытых причин (#1097).
 */
@Injectable()
export class AbsencesDashboardProvider implements DashboardSourceProvider {
  readonly dashboardSourceKind: DashboardSourceKind = 'absences';

  constructor(
    private readonly flags: FeatureFlagService,
    private readonly queryService: AbsencesQueryService,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly access?: AbsenceAccessService,
  ) {}

  /** Область видимости деталей отсутствий актёра (fail-closed: только свои при отсутствии сервиса). */
  private async resolveScope(actor: AuthUser): Promise<AbsenceScope> {
    if (this.access) return this.access.scopeOf(actor);
    return {
      actorId: actor.id,
      all: actor.permissions.includes(Permission.ABSENCE_MANAGE),
      subordinateIds: new Set<string>(),
    };
  }

  async isAvailable(): Promise<boolean> {
    return this.flags.isEnabled('absences');
  }

  async execute(query: WidgetQueryBody, actor: AuthUser): Promise<WidgetQueryResult> {
    const generatedAt = new Date().toISOString();
    if (!(await this.isAvailable())) {
      return { status: 'module_disabled', generatedAt, data: null };
    }
    // Совпадает с `@RequirePermissions(Permission.DIRECTORY_READ)` в AbsencesController (S1A-10).
    if (!actor.permissions.includes(Permission.DIRECTORY_READ)) {
      return { status: 'no_access', generatedAt, data: null };
    }
    if (
      query.kind === 'pivot' ||
      query.kind === 'table' ||
      ('builderQuery' in query && query.builderQuery)
    ) {
      return this.executeBuilderQuery(query, actor);
    }
    const current = await this.queryService.current(actor);
    const filters = query.kind === 'kpi' || query.kind === 'chart' ? query.filters : undefined;
    const deptSet =
      filters?.departmentId && this.profiles.findIdsByDepartment
        ? new Set(
            await this.profiles.findIdsByDepartment(
              filters.departmentId === 'no-department' ? null : filters.departmentId,
            ),
          )
        : null;
    const activeItems = current.items.filter(
      (item) =>
        item.state === 'active' &&
        (!filters?.absenceType || item.type === filters.absenceType) &&
        (!filters?.userId || item.userId === filters.userId) &&
        (!deptSet || deptSet.has(item.userId)),
    );

    if (query.kind === 'kpi' && query.metric === 'absences_today_count') {
      return {
        status: 'ok',
        generatedAt,
        data: {
          kind: 'kpi',
          value: activeItems.length,
          previousValue: null,
          deltaPercent: null,
        },
      };
    }

    if (query.kind === 'chart' && query.metric === 'absences_by_type') {
      if (activeItems.length === 0) {
        return { status: 'empty', generatedAt, data: { kind: 'chart', points: [], total: 0 } };
      }
      const counts = new Map<string, number>();
      for (const item of activeItems) {
        counts.set(item.type, (counts.get(item.type) ?? 0) + 1);
      }
      const points: ChartPoint[] = [...counts.entries()]
        .map(([type, value]) => ({
          key: type,
          label: ui.absences.types[type as keyof typeof ui.absences.types] ?? type,
          value,
        }))
        .sort((a, b) => b.value - a.value);
      return {
        status: 'ok',
        generatedAt,
        data: { kind: 'chart', unit: 'чел.', points, total: activeItems.length },
      };
    }

    if (query.kind === 'absences_today') {
      const filtered = query.showUpcoming ? current.items : activeItems;
      const ordered = [...filtered]
        .sort((a, b) => {
          if (a.state !== b.state) return a.state === 'active' ? -1 : 1;
          return a.startDate.localeCompare(b.startDate);
        })
        .slice(0, query.limit);

      if (ordered.length === 0) {
        return {
          status: 'empty',
          generatedAt,
          data: { kind: 'absences_today', todayCount: activeItems.length, items: [] },
        };
      }
      const refs = await this.profiles.findRefs(ordered.map((item) => item.userId));
      const refMap = new Map(refs.map((r) => [r.id, r]));
      const items: DashboardAbsenceItem[] = [];
      for (const entry of ordered) {
        const user = refMap.get(entry.userId);
        if (!user) continue;
        items.push({
          user,
          type: entry.type,
          startDate: entry.startDate,
          endDate: entry.endDate,
          isCurrent: entry.state === 'active',
        });
      }
      return {
        status: items.length > 0 ? 'ok' : 'empty',
        generatedAt,
        data: { kind: 'absences_today', todayCount: activeItems.length, items },
      };
    }

    return { status: 'empty', generatedAt, data: null };
  }

  /** Выполнение No-Code BI-конструктора (`absences`) с маскировкой приватных причин и только `confirmed`. */
  async executeBuilderQuery(query: WidgetQueryBody, actor: AuthUser): Promise<WidgetQueryResult> {
    const generatedAt = new Date().toISOString();
    if (!(await this.isAvailable()) || !this.prisma) {
      return { status: 'module_disabled', generatedAt, data: null };
    }
    if (!actor.permissions.includes(Permission.DIRECTORY_READ)) {
      return { status: 'no_access', generatedAt, data: null };
    }
    const scope = await this.resolveScope(actor);
    const spec = buildAbsencesBiSpec(scope);
    const period = 'period' in query ? query.period : '30d';
    const customRange = 'customRange' in query ? query.customRange : undefined;
    const bounds = resolvePeriodBounds(period, new Date(), customRange);
    return executeBiBuilderQuery(
      this.prisma,
      query,
      spec,
      [Prisma.sql`a."status" = 'confirmed'`, Prisma.sql`u."status" = 'active'`],
      bounds,
    );
  }

  /** Drill-down («Показать записи») по оформленным отсутствиям активных сотрудников с маскировкой приватных причин. */
  async drillDown(body: DrilldownQueryBody, actor: AuthUser): Promise<DrilldownResponse> {
    if (!(await this.isAvailable()) || !this.prisma)
      return { title: 'Отсутствия', items: [], total: 0 };
    if (!actor.permissions.includes(Permission.DIRECTORY_READ)) {
      return { title: 'Отсутствия', items: [], total: 0 };
    }
    const scope = await this.resolveScope(actor);
    const spec = buildAbsencesBiSpec(scope);
    const { query } = body;
    const bq =
      query.kind === 'pivot' || query.kind === 'table'
        ? query.builderQuery
        : 'builderQuery' in query
          ? query.builderQuery
          : undefined;
    const hasBuilderQuery = query.kind === 'pivot' || query.kind === 'table' || Boolean(bq);
    const extra: Prisma.Sql[] = [Prisma.sql`u."status" = 'active'`];
    let bounds: ReturnType<typeof resolvePeriodBounds> | null = null;
    if (hasBuilderQuery) {
      const period = 'period' in query ? query.period : '30d';
      const customRange = 'customRange' in query ? query.customRange : undefined;
      bounds = resolvePeriodBounds(period, new Date(), customRange);
      // При наличии bq.groupBy ось бакета уже применит executeBiDrilldown — не дублируем.
      if (!bq?.groupBy && body.dimension === 'absenceType' && body.bucketKey) {
        extra.push(Prisma.sql`(${buildPublicTypeSql(scope)}) = ${body.bucketKey}`);
      }
    } else {
      // Preset-виджеты Главной (`absences_by_type`, `absences_today_count`): активные сегодня сотрудники.
      const today = companyDate(new Date());
      extra.push(
        Prisma.sql`a."start_date" <= ${today}::date`,
        Prisma.sql`(a."end_date" IS NULL OR a."end_date" >= ${today}::date)`,
      );
      if (body.dimension === 'absenceType' && body.bucketKey) {
        extra.push(Prisma.sql`(${buildPublicTypeSql(scope)}) = ${body.bucketKey}`);
      }
    }
    return executeBiDrilldown(
      this.prisma,
      body,
      spec,
      [Prisma.sql`a."status" = 'confirmed'`],
      bounds,
      extra,
    );
  }

  /** Схема сущности `absences` для конструктора. */
  async describeSchema(actor: AuthUser): Promise<BiBuilderEntitySchemaMeta[]> {
    if (!(await this.isAvailable()) || !actor.permissions.includes(Permission.DIRECTORY_READ))
      return [];
    return [buildBiEntitySchema(buildAbsencesBiSpec())];
  }
}
