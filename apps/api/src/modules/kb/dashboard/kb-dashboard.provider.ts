import { Injectable } from '@nestjs/common';
import {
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
import { KbAccessService } from '../kb-access.service.js';

const KB_BI_SPEC: BiEntitySqlSpec = {
  entity: 'kb_pages',
  label: 'База знаний',
  fromSql: Prisma.sql`
    "kb_pages" kp
    INNER JOIN "kb_spaces" ks ON ks."id" = kp."space_id"
    LEFT JOIN "users" u ON u."id" = kp."author_id"
  `,
  idExpr: Prisma.sql`kp."id"`,
  titleExpr: Prisma.sql`kp."title"`,
  subtitleExpr: Prisma.sql`ks."name"`,
  dateExpr: Prisma.sql`kp."updated_at"`,
  drilldownEntityKind: 'kb_page',
  columns: {
    title: {
      key: 'title',
      label: 'Заголовок статьи',
      type: 'text',
      expr: Prisma.sql`kp."title"`,
      groupable: false,
      aggregatable: false,
    },
    spaceId: {
      key: 'spaceId',
      label: 'База знаний',
      type: 'enum',
      expr: Prisma.sql`kp."space_id"`,
      labelExpr: Prisma.sql`ks."name"`,
      groupable: true,
      aggregatable: false,
    },
    status: {
      key: 'status',
      label: 'Статус',
      type: 'enum',
      expr: Prisma.sql`kp."status"`,
      labelExpr: Prisma.sql`CASE kp."status" WHEN 'published' THEN 'Опубликовано' WHEN 'draft' THEN 'Черновик' ELSE 'Архив' END`,
      groupable: true,
      aggregatable: false,
    },
    authorId: {
      key: 'authorId',
      label: 'Автор',
      type: 'user',
      expr: Prisma.sql`kp."author_id"`,
      labelExpr: Prisma.sql`COALESCE(u."display_name", 'Сотрудник')`,
      groupable: true,
      aggregatable: false,
    },
    updatedAt: {
      key: 'updatedAt',
      label: 'Обновлено',
      type: 'date',
      expr: Prisma.sql`kp."updated_at"`,
      groupable: true,
      aggregatable: false,
    },
  },
};

const KB_STATUS_LABELS: Record<string, string> = {
  published: 'Опубликовано',
  draft: 'Черновики',
  archived: 'В архиве',
};

/**
 * BI-провайдер модуля `kb` (#1466, ADR-0058): статьи Базы знаний по статусам
 * (`kb_pages_by_status`) и No-Code конструктор по `kb_pages` строго по правам
 * `KbAccessService` (I8 — закрытые корпоративные и проектные базы не утекают).
 */
@Injectable()
export class KbDashboardProvider implements DashboardSourceProvider {
  readonly dashboardSourceKind: DashboardSourceKind = 'kb';

  constructor(
    private readonly prisma: PrismaService,
    private readonly flags: FeatureFlagService,
    private readonly kbAccess: KbAccessService,
  ) {}

  async isAvailable(): Promise<boolean> {
    return this.flags.isEnabled('kb');
  }

  private async visibleSpaceIds(
    actor: AuthUser,
  ): Promise<{ readAll: string[]; editIds: string[] }> {
    const spaces = await this.prisma.kbSpace.findMany({
      where: { archivedAt: null },
      select: {
        id: true,
        name: true,
        kind: true,
        projectId: true,
        createdById: true,
        readMode: true,
        editMode: true,
        projectEditMode: true,
        curatorId: true,
        isSystem: true,
        archivedAt: true,
        accessRules: {
          select: { id: true, subjectKind: true, subjectId: true, level: true },
        },
      },
    });
    if (spaces.length === 0) return { readAll: [], editIds: [] };
    const map = await this.kbAccess.resolveSpacesAccess(spaces, actor, { fresh: true });
    const readAll: string[] = [];
    const editIds: string[] = [];
    for (const s of spaces) {
      const a = map.get(s.id);
      if (!a?.canRead) continue;
      readAll.push(s.id);
      if (a.canEdit) editIds.push(s.id);
    }
    return { readAll, editIds };
  }

  private async rbacSql(actor: AuthUser): Promise<Prisma.Sql[]> {
    const { readAll, editIds } = await this.visibleSpaceIds(actor);
    if (readAll.length === 0) return [Prisma.sql`false`];
    // Проверка цепочки предков (#1709): читатель без `canEdit` не должен видеть в BI
    // опубликованные статьи, вложенные под чужой черновик или архивного предка.
    const noHiddenAncestors = Prisma.sql`NOT EXISTS (
      WITH RECURSIVE anc(id, parent_id, status, author_id, depth, visited) AS (
        SELECT a.id, a.parent_id, a.status, a.author_id, 1, ARRAY[kp."id", a.id]
        FROM "kb_pages" a
        WHERE a.id = kp."parent_id"
        UNION ALL
        SELECT p.id, p.parent_id, p.status, p.author_id, anc.depth + 1, anc.visited || p.id
        FROM "kb_pages" p
        JOIN anc ON p.id = anc.parent_id
        WHERE anc.depth < 32 AND NOT (p.id = ANY(anc.visited))
      )
      SELECT 1 FROM anc
      WHERE anc.status <> 'published' AND anc.author_id <> ${actor.id}::uuid
    )`;
    const ancestorGuard =
      editIds.length > 0
        ? Prisma.sql`(kp."parent_id" IS NULL OR kp."space_id" = ANY(${editIds}::uuid[]) OR ${noHiddenAncestors})`
        : Prisma.sql`(kp."parent_id" IS NULL OR ${noHiddenAncestors})`;
    return [
      Prisma.sql`kp."kind" = 'page'`,
      Prisma.sql`kp."space_id" = ANY(${readAll}::uuid[])`,
      // Черновики и архив видны только редакторам базы или автору черновика (I8).
      editIds.length > 0
        ? Prisma.sql`(kp."status" = 'published' OR kp."author_id" = ${actor.id}::uuid OR kp."space_id" = ANY(${editIds}::uuid[]))`
        : Prisma.sql`(kp."status" = 'published' OR kp."author_id" = ${actor.id}::uuid)`,
      ancestorGuard,
    ];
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
      return this.executeBuilderQuery(query, actor);
    }
    if (query.kind === 'chart' && query.metric === 'kb_pages_by_status') {
      const whereSql = Prisma.join(await this.rbacSql(actor), ' AND ');
      const rows = await runWithBiTimeout(
        this.prisma,
        (tx) => tx.$queryRaw<{ status: string; cnt: number }[]>`
          SELECT kp."status" AS status, COUNT(*)::int AS cnt
          FROM "kb_pages" kp
          WHERE ${whereSql}
          GROUP BY kp."status"
          ORDER BY cnt DESC
        `,
      );
      if (rows.length === 0) return { status: 'empty', generatedAt, data: null };
      const points: ChartPoint[] = rows.map((r) => ({
        key: r.status,
        label: KB_STATUS_LABELS[r.status] ?? r.status,
        value: r.cnt,
      }));
      return {
        status: 'ok',
        generatedAt,
        data: { kind: 'chart', points, total: rows.reduce((a, b) => a + b.cnt, 0) },
      };
    }
    return { status: 'empty', generatedAt, data: null };
  }

  async executeBuilderQuery(query: WidgetQueryBody, actor: AuthUser): Promise<WidgetQueryResult> {
    if (!(await this.isAvailable())) {
      return { status: 'module_disabled', generatedAt: new Date().toISOString(), data: null };
    }
    const period = 'period' in query ? query.period : 'all';
    const customRange = 'customRange' in query ? query.customRange : undefined;
    const bounds = resolvePeriodBounds(period, new Date(), customRange);
    return executeBiBuilderQuery(this.prisma, query, KB_BI_SPEC, await this.rbacSql(actor), bounds);
  }

  async drillDown(body: DrilldownQueryBody, actor: AuthUser): Promise<DrilldownResponse> {
    if (!(await this.isAvailable())) return { title: 'Статьи БЗ', items: [], total: 0 };
    return executeBiDrilldown(this.prisma, body, KB_BI_SPEC, await this.rbacSql(actor), null);
  }

  async describeSchema(): Promise<BiBuilderEntitySchemaMeta[]> {
    if (!(await this.isAvailable())) return [];
    return [buildBiEntitySchema(KB_BI_SPEC)];
  }
}
