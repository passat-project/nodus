import { Injectable } from '@nestjs/common';
import {
  Permission,
  type AuthUser,
  type BiBuilderEntitySchemaMeta,
  type BirthdayEntry,
  type ChartPoint,
  type DashboardSourceKind,
  type DrilldownQueryBody,
  type DrilldownResponse,
  type LeaderboardRow,
  type WidgetQueryBody,
  type WidgetQueryResult,
} from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import {
  IMMUTABLE_MEDIA_BUCKET_SECONDS,
  SignedUrlService,
} from '../../../core/crypto/signed-url.service.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import {
  executeBiBuilderQuery,
  executeBiDrilldown,
} from '../../../core/lists/bi-query-executor.js';
import { buildBiEntitySchema, type BiEntitySqlSpec } from '../../../core/lists/bi-query-sql.js';
import { companyTodayIso } from '../../../core/ports/dashboard-period.js';
import type { DashboardSourceProvider } from '../../../core/ports/dashboard-source.port.js';

/** SQL-спецификация сущности `users` для BI-конструктора (без `birth_date` и секретов). */
const USERS_BI_SPEC: BiEntitySqlSpec = {
  entity: 'users',
  label: 'Сотрудники',
  fromSql: Prisma.sql`
    "users" u
    LEFT JOIN "departments" d ON d."id" = u."department_id"
    LEFT JOIN "positions" p ON p."id" = u."position_id"
  `,
  idExpr: Prisma.sql`u."id"`,
  titleExpr: Prisma.sql`u."display_name"`,
  subtitleExpr: Prisma.sql`COALESCE(p."name", d."name", '')`,
  drilldownEntityKind: 'user',
  columns: {
    displayName: {
      key: 'displayName',
      label: 'Сотрудник',
      type: 'text',
      expr: Prisma.sql`u."display_name"`,
      groupable: false,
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
    positionId: {
      key: 'positionId',
      label: 'Должность',
      type: 'text',
      expr: Prisma.sql`u."position_id"`,
      labelExpr: Prisma.sql`COALESCE(p."name", 'Без должности')`,
      groupable: true,
      aggregatable: false,
    },
    isRemote: {
      key: 'isRemote',
      label: 'Удалённый формат',
      type: 'boolean',
      expr: Prisma.sql`u."is_remote"`,
      labelExpr: Prisma.sql`CASE WHEN u."is_remote" THEN 'Удалённо' ELSE 'В офисе' END`,
      groupable: true,
      aggregatable: false,
    },
    workRate: {
      key: 'workRate',
      label: 'Ставка',
      type: 'number',
      expr: Prisma.sql`u."work_rate"`,
      groupable: false,
      aggregatable: true,
    },
  },
};

/**
 * BI-провайдер модуля `directory` (#1201, ADR-0058): активный штат, удалённые
 * сотрудники, разбивка по управленческим подразделениям и ближайшие дни рождения.
 * Модуль ядровой (без фичефлага, I10). Год рождения никогда не покидает сервер (#342).
 */
@Injectable()
export class DirectoryDashboardProvider implements DashboardSourceProvider {
  readonly dashboardSourceKind: DashboardSourceKind = 'directory';

  constructor(
    private readonly prisma: PrismaService,
    private readonly signedUrls: SignedUrlService,
  ) {}

  async isAvailable(): Promise<boolean> {
    return true;
  }

  async execute(query: WidgetQueryBody, actor: AuthUser): Promise<WidgetQueryResult> {
    const generatedAt = new Date().toISOString();
    // Строгий RBAC на уровне смотрящего (ADR-0058, аудит S1A-10): доступ к штату,
    // оргструктуре и дням рождения требует `directory.read`, как в контроллерах справочника.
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
    if (query.kind === 'birthdays') {
      return this.queryBirthdays(query.daysAhead, query.limit, generatedAt);
    }
    if (query.kind === 'kpi') {
      const filterWhere = {
        ...(query.filters?.departmentId
          ? {
              departmentId:
                query.filters.departmentId === 'no-department' ? null : query.filters.departmentId,
            }
          : {}),
        ...(query.filters?.userId ? { id: query.filters.userId } : {}),
      };
      if (query.metric === 'employees_active') {
        const count = await this.prisma.user.count({
          where: { status: 'active', ...filterWhere },
        });
        return {
          status: 'ok',
          generatedAt,
          data: { kind: 'kpi', value: count, previousValue: null, deltaPercent: null },
        };
      }
      if (query.metric === 'employees_remote') {
        const count = await this.prisma.user.count({
          where: { status: 'active', isRemote: true, ...filterWhere },
        });
        return {
          status: 'ok',
          generatedAt,
          data: { kind: 'kpi', value: count, previousValue: null, deltaPercent: null },
        };
      }
    }
    if (
      (query.kind === 'chart' || query.kind === 'leaderboard') &&
      query.metric === 'employees_by_department'
    ) {
      return this.queryByDepartment(
        query.kind,
        query.kind === 'leaderboard' ? query.limit : 12,
        generatedAt,
        query.filters?.departmentId,
      );
    }
    return { status: 'empty', generatedAt, data: null };
  }

  /** Штат по управленческим подразделениям (только активные сотрудники). */
  private async queryByDepartment(
    kind: 'chart' | 'leaderboard',
    limit: number,
    generatedAt: string,
    departmentId?: string,
  ): Promise<WidgetQueryResult> {
    const grouped = await this.prisma.user.groupBy({
      by: ['departmentId'],
      where: {
        status: 'active',
        ...(departmentId
          ? { departmentId: departmentId === 'no-department' ? null : departmentId }
          : {}),
      },
      _count: { _all: true },
    });
    if (grouped.length === 0) return { status: 'empty', generatedAt, data: null };
    const deptIds = grouped
      .map((row) => row.departmentId)
      .filter((id): id is string => id !== null);
    const depts =
      deptIds.length > 0
        ? await this.prisma.department.findMany({
            where: { id: { in: deptIds } },
            select: { id: true, name: true },
          })
        : [];
    const nameById = new Map(depts.map((d) => [d.id, d.name]));
    const sorted = grouped
      .map((row) => ({
        id: row.departmentId ?? 'no-department',
        label: row.departmentId
          ? (nameById.get(row.departmentId) ?? 'Подразделение')
          : 'Без подразделения',
        value: row._count._all,
      }))
      .sort((a, b) => b.value - a.value)
      .slice(0, limit);

    if (kind === 'leaderboard') {
      const rows: LeaderboardRow[] = sorted.map((item) => ({
        id: item.id,
        label: item.label,
        value: item.value,
        unit: 'чел.',
        linkTo: '/company?view=structure',
      }));
      return { status: 'ok', generatedAt, data: { kind: 'leaderboard', unit: 'чел.', rows } };
    }
    const points: ChartPoint[] = sorted.map((item) => ({
      key: item.id,
      label: item.label,
      value: item.value,
    }));
    const total = sorted.reduce((acc, item) => acc + item.value, 0);
    return { status: 'ok', generatedAt, data: { kind: 'chart', unit: 'чел.', points, total } };
  }

  /** Ближайшие дни рождения по поясу компании без раскрытия года рождения (#342). */
  private async queryBirthdays(
    daysAhead: number,
    limit: number,
    generatedAt: string,
  ): Promise<WidgetQueryResult> {
    const users = await this.prisma.user.findMany({
      where: { status: 'active', birthDate: { not: null } },
      select: { id: true, displayName: true, avatarFileId: true, birthDate: true },
    });
    const todayIso = companyTodayIso();
    const [year = 2026, month = 1, day = 1] = todayIso.split('-').map(Number);
    const todayUtc = Date.UTC(year, month - 1, day);
    const DAY_MS = 24 * 60 * 60 * 1000;

    const picked: { entry: BirthdayEntry; diffDays: number }[] = [];
    for (const user of users) {
      if (!user.birthDate) continue;
      const bMonth = user.birthDate.getUTCMonth();
      const bDay = user.birthDate.getUTCDate();
      // 29 февраля в невисокосный год переносится на 1 марта (UTC).
      let candidate = Date.UTC(year, bMonth, bDay);
      if (candidate < todayUtc) candidate = Date.UTC(year + 1, bMonth, bDay);
      const diffDays = Math.round((candidate - todayUtc) / DAY_MS);
      if (diffDays < 0 || diffDays > daysAhead) continue;
      const anniversary = new Date(candidate).toISOString().slice(0, 10);
      picked.push({
        diffDays,
        entry: {
          user: {
            id: user.id,
            displayName: user.displayName,
            avatarUrl: user.avatarFileId
              ? this.signedUrls.fileContentUrl(user.avatarFileId, {
                  bucketSeconds: IMMUTABLE_MEDIA_BUCKET_SECONDS,
                })
              : null,
          },
          date: anniversary,
          isToday: diffDays === 0,
        },
      });
    }
    picked.sort(
      (a, b) =>
        a.diffDays - b.diffDays ||
        a.entry.user.displayName.localeCompare(b.entry.user.displayName, 'ru'),
    );
    const items = picked.slice(0, limit).map((p) => p.entry);
    if (items.length === 0)
      return { status: 'empty', generatedAt, data: { kind: 'birthdays', items: [] } };
    return { status: 'ok', generatedAt, data: { kind: 'birthdays', items } };
  }

  /** Выполнение No-Code BI-конструктора (`users`) под `directory.read`. */
  async executeBuilderQuery(query: WidgetQueryBody, actor: AuthUser): Promise<WidgetQueryResult> {
    if (!actor.permissions.includes(Permission.DIRECTORY_READ)) {
      return { status: 'no_access', generatedAt: new Date().toISOString(), data: null };
    }
    return executeBiBuilderQuery(
      this.prisma,
      query,
      USERS_BI_SPEC,
      [Prisma.sql`u."status" = 'active'`],
      null,
    );
  }

  /** Drill-down («Показать записи») по сотрудникам. */
  async drillDown(body: DrilldownQueryBody, actor: AuthUser): Promise<DrilldownResponse> {
    if (!actor.permissions.includes(Permission.DIRECTORY_READ)) {
      return { title: 'Сотрудники', items: [], total: 0 };
    }
    const extra: Prisma.Sql[] = [];
    if (body.dimension === 'departmentId' && body.bucketKey) {
      extra.push(
        body.bucketKey === 'no-department'
          ? Prisma.sql`u."department_id" IS NULL`
          : Prisma.sql`u."department_id"::text = ${body.bucketKey}`,
      );
    }
    return executeBiDrilldown(
      this.prisma,
      body,
      USERS_BI_SPEC,
      [Prisma.sql`u."status" = 'active'`],
      null,
      extra,
    );
  }

  /** Схема сущности `users` для конструктора. */
  async describeSchema(actor: AuthUser): Promise<BiBuilderEntitySchemaMeta[]> {
    if (!actor.permissions.includes(Permission.DIRECTORY_READ)) return [];
    return [buildBiEntitySchema(USERS_BI_SPEC)];
  }
}
