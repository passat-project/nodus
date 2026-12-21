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
import {
  buildBiEntitySchema,
  runWithBiTimeout,
  type BiEntitySqlSpec,
} from '../../../core/lists/bi-query-sql.js';
import { resolvePeriodBounds } from '../../../core/ports/dashboard-period.js';
import type { DashboardSourceProvider } from '../../../core/ports/dashboard-source.port.js';
import { sqlUsageVisible, storageVisibilityScopeFor } from '../admin/storage-privacy.util.js';

const FILES_BI_SPEC: BiEntitySqlSpec = {
  entity: 'files',
  label: 'Файлы и хранилище',
  fromSql: Prisma.sql`"file_objects" f LEFT JOIN "users" u ON u."id" = f."owner_id"`,
  idExpr: Prisma.sql`f."id"`,
  titleExpr: Prisma.sql`f."name"`,
  subtitleExpr: Prisma.sql`f."mime"`,
  dateExpr: Prisma.sql`f."created_at"`,
  drilldownEntityKind: 'file',
  columns: {
    name: {
      key: 'name',
      label: 'Имя файла',
      type: 'text',
      expr: Prisma.sql`f."name"`,
      groupable: false,
      aggregatable: false,
    },
    mimeGroup: {
      key: 'mimeGroup',
      label: 'Тип файла',
      type: 'enum',
      expr: Prisma.sql`CASE
        WHEN f."mime" LIKE 'image/%' THEN 'Изображения'
        WHEN f."mime" = 'application/pdf' THEN 'PDF'
        WHEN f."mime" LIKE '%word%' OR f."mime" LIKE '%excel%' OR f."mime" LIKE '%spreadsheet%' OR f."mime" LIKE '%presentation%' THEN 'Офисные документы'
        WHEN f."mime" LIKE 'video/%' OR f."mime" LIKE 'audio/%' THEN 'Аудио / Видео'
        ELSE 'Прочие'
      END`,
      groupable: true,
      aggregatable: false,
    },
    sizeMb: {
      key: 'sizeMb',
      label: 'Размер (МБ)',
      type: 'number',
      expr: Prisma.sql`f."size"`,
      groupable: false,
      aggregatable: true,
      scaleDivisor: 1048576,
    },
    ownerId: {
      key: 'ownerId',
      label: 'Владелец',
      type: 'user',
      expr: Prisma.sql`f."owner_id"`,
      labelExpr: Prisma.sql`COALESCE(u."display_name", 'Сотрудник')`,
      groupable: true,
      aggregatable: false,
    },
    createdAt: {
      key: 'createdAt',
      label: 'Дата загрузки',
      type: 'date',
      expr: Prisma.sql`f."created_at"`,
      groupable: true,
      aggregatable: false,
    },
  },
};

/**
 * BI-провайдер модуля `files` (#1466, #1709, ADR-0058): объём хранилища (`files_storage_bytes_total`),
 * разбивка по типам файлов (`files_by_mime_group`) и No-Code конструктор по `file_objects`.
 * Строгий RLS: глобальные агрегаты видны только держателям `portal_settings.manage` с фильтрацией
 * по разрешённым доменам приватности `file_usage_index`; конструктор и drill-down — всегда только
 * собственные файлы (`owner_id = actor.id`).
 */
@Injectable()
export class FilesDashboardProvider implements DashboardSourceProvider {
  readonly dashboardSourceKind: DashboardSourceKind = 'files';

  constructor(private readonly prisma: PrismaService) {}

  async isAvailable(): Promise<boolean> {
    return true;
  }

  /**
   * SQL-RLS для `file_objects` (I8, #1709):
   * - `allowGlobalAggregate = true`: агрегаты объёма хранилища для `portal_settings.manage`
   *   с fail-closed проверкой доменов приватности в `file_usage_index`;
   * - `allowGlobalAggregate = false` (конструктор и drill-down): ВСЕГДА только собственные файлы `owner_id = actor.id`,
   *   чтобы даже администратор не мог видеть имена и метаданные чужих личных/приватных вложений.
   */
  private rbacSql(actor: AuthUser, allowGlobalAggregate: boolean): Prisma.Sql[] {
    const base: Prisma.Sql[] = [
      Prisma.sql`f."deleted_at" IS NULL`,
      Prisma.sql`f."derived_from" IS NULL`,
    ];
    const isAdmin =
      allowGlobalAggregate && actor.permissions.includes(Permission.PORTAL_SETTINGS_MANAGE);
    if (!isAdmin) {
      base.push(Prisma.sql`f."owner_id" = ${actor.id}::uuid`);
      return base;
    }
    const vis = sqlUsageVisible('fui', storageVisibilityScopeFor(actor));
    base.push(
      Prisma.sql`EXISTS (SELECT 1 FROM "file_usage_index" fui WHERE fui."file_id" = f."id" AND ${vis})`,
    );
    return base;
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

    const clauses = this.rbacSql(actor, true);
    const period = 'period' in query ? query.period : 'all';
    const customRange = 'customRange' in query ? query.customRange : undefined;
    const bounds = resolvePeriodBounds(period, new Date(), customRange);
    if (bounds) {
      clauses.push(Prisma.sql`f."created_at" >= ${bounds.from} AND f."created_at" < ${bounds.to}`);
    }
    const whereSql = Prisma.join(clauses, ' AND ');

    if (query.kind === 'kpi' && query.metric === 'files_storage_bytes_total') {
      const rows = await runWithBiTimeout(
        this.prisma,
        (tx) =>
          tx.$queryRaw<{ bytes: number }[]>`
          SELECT COALESCE(SUM(f."size"), 0)::float8 AS bytes
          FROM "file_objects" f
          WHERE ${whereSql}
        `,
      );
      const mb = Math.round(((rows[0]?.bytes ?? 0) / 1048576) * 10) / 10;
      return {
        status: 'ok',
        generatedAt,
        data: { kind: 'kpi', value: mb, unit: 'МБ', previousValue: null, deltaPercent: null },
      };
    }

    if (query.kind === 'chart' && query.metric === 'files_by_mime_group') {
      const rows = await runWithBiTimeout(
        this.prisma,
        (tx) =>
          tx.$queryRaw<{ grp: string; mb: number }[]>`
          SELECT
            CASE
              WHEN f."mime" LIKE 'image/%' THEN 'Изображения'
              WHEN f."mime" = 'application/pdf' THEN 'PDF'
              WHEN f."mime" LIKE '%word%' OR f."mime" LIKE '%excel%' OR f."mime" LIKE '%spreadsheet%' OR f."mime" LIKE '%presentation%' THEN 'Офисные документы'
              WHEN f."mime" LIKE 'video/%' OR f."mime" LIKE 'audio/%' THEN 'Аудио / Видео'
              ELSE 'Прочие'
            END AS grp,
            ROUND((COALESCE(SUM(f."size"), 0) / 1048576.0)::numeric, 1)::float8 AS mb
          FROM "file_objects" f
          WHERE ${whereSql}
          GROUP BY 1
          ORDER BY 2 DESC
        `,
      );
      if (rows.length === 0) return { status: 'empty', generatedAt, data: null };
      const points: ChartPoint[] = rows.map((r) => ({
        key: r.grp,
        label: r.grp,
        value: Number(r.mb ?? 0),
      }));
      return {
        status: 'ok',
        generatedAt,
        data: { kind: 'chart', unit: 'МБ', points },
      };
    }

    return { status: 'empty', generatedAt, data: null };
  }

  async executeBuilderQuery(query: WidgetQueryBody, actor: AuthUser): Promise<WidgetQueryResult> {
    const period = 'period' in query ? query.period : 'all';
    const customRange = 'customRange' in query ? query.customRange : undefined;
    const bounds = resolvePeriodBounds(period, new Date(), customRange);
    return executeBiBuilderQuery(
      this.prisma,
      query,
      FILES_BI_SPEC,
      this.rbacSql(actor, false),
      bounds,
    );
  }

  async drillDown(body: DrilldownQueryBody, actor: AuthUser): Promise<DrilldownResponse> {
    const period = 'period' in body.query ? body.query.period : 'all';
    const customRange = 'customRange' in body.query ? body.query.customRange : undefined;
    const bounds = resolvePeriodBounds(period, new Date(), customRange);
    return executeBiDrilldown(this.prisma, body, FILES_BI_SPEC, this.rbacSql(actor, false), bounds);
  }

  async describeSchema(): Promise<BiBuilderEntitySchemaMeta[]> {
    return [buildBiEntitySchema(FILES_BI_SPEC)];
  }
}
