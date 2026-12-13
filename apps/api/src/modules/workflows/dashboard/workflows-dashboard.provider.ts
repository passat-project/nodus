import { Inject, Injectable, Optional } from '@nestjs/common';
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
import {
  LETTER_REF_READER,
  type LetterRefReader,
} from '../../correspondence/ports/letter-ref-reader.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { TASK_REF_READER, type TaskRefReader } from '../../tasks/ports/task-ref-reader.port.js';

const TRANSITIONS_BI_SPEC: BiEntitySqlSpec = {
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

/** Чанкованный батч видимости по 5000 UUID без переполнения лимита bind-параметров PG. */
async function chunkedVisible(
  ids: readonly string[],
  fn: (chunk: readonly string[]) => Promise<ReadonlySet<string>>,
): Promise<string[]> {
  const out: string[] = [];
  for (let i = 0; i < ids.length; i += 5000) {
    const visible = await fn(ids.slice(i, i + 5000));
    for (const id of visible) out.push(id);
  }
  return out;
}

/**
 * BI-провайдер модуля `workflows` (#1466, ADR-0058): SLA прохождения стадий
 * (`tasks_avg_stage_hours`), количество возвратов на доработку (`tasks_return_count`)
 * и No-Code конструктор по `transition_records`.
 * Строгий RLS через read-порты модулей-владельцев (I3, I8, I10): конфиденциальные задачи/письма,
 * секретные проекты и выключенные фичефлагом модули полностью исключаются.
 */
@Injectable()
export class WorkflowsDashboardProvider implements DashboardSourceProvider {
  readonly dashboardSourceKind: DashboardSourceKind = 'workflows';

  constructor(
    private readonly prisma: PrismaService,
    private readonly flags: FeatureFlagService,
    @Optional() @Inject(TASK_REF_READER) private readonly taskRefs?: TaskRefReader,
    @Optional() @Inject(LETTER_REF_READER) private readonly letterRefs?: LetterRefReader,
    @Optional() @Inject(PROJECT_READER) private readonly projectReader?: ProjectReader,
  ) {}

  async isAvailable(): Promise<boolean> {
    return true;
  }

  /** Строит fail-closed SQL-фильтр видимых переходов по правам каждого модуля-владельца (I3/I8/I10). */
  private async buildRbacSql(
    actor: AuthUser,
    onlyKind?: 'task',
    from?: Date | null,
    to?: Date,
  ): Promise<Prisma.Sql[]> {
    const [tasksOn, lettersOn, projectsOn] = await Promise.all([
      this.flags.isEnabled('tasks'),
      onlyKind ? Promise.resolve(false) : this.flags.isEnabled('correspondence'),
      onlyKind ? Promise.resolve(false) : this.flags.isEnabled('projects'),
    ]);
    const allowedKinds: string[] = [];
    if (tasksOn && this.taskRefs) allowedKinds.push('task');
    if (lettersOn && this.letterRefs) allowedKinds.push('letter');
    if (projectsOn && this.projectReader) allowedKinds.push('project');
    if (allowedKinds.length === 0) return [Prisma.sql`false`];

    const whereParts: Prisma.Sql[] = [Prisma.sql`tr."entity_kind" = ANY(${allowedKinds}::text[])`];
    if (from && to) {
      whereParts.push(Prisma.sql`tr."created_at" >= ${from} AND tr."created_at" <= ${to}`);
    }
    const distinctRows = await runWithBiTimeout(
      this.prisma,
      (tx) =>
        tx.$queryRaw<{ entity_kind: string; entity_id: string }[]>`
        SELECT entity_kind, entity_id
        FROM (
          SELECT DISTINCT ON (tr."entity_kind", tr."entity_id")
            tr."entity_kind" AS entity_kind,
            tr."entity_id"::text AS entity_id,
            tr."created_at" AS created_at
          FROM "transition_records" tr
          WHERE ${Prisma.join(whereParts, ' AND ')}
          ORDER BY tr."entity_kind", tr."entity_id", tr."created_at" DESC
        ) sub
        ORDER BY sub.created_at DESC
        LIMIT 10000
      `,
    );
    const taskIds: string[] = [];
    const letterIds: string[] = [];
    const projectIds: string[] = [];
    for (const r of distinctRows) {
      if (r.entity_kind === 'task') taskIds.push(r.entity_id);
      else if (r.entity_kind === 'letter') letterIds.push(r.entity_id);
      else if (r.entity_kind === 'project') projectIds.push(r.entity_id);
    }

    const [visTasks, visLetters, visProjects] = await Promise.all([
      taskIds.length > 0 && this.taskRefs
        ? chunkedVisible(taskIds, (c) => this.taskRefs!.visibleForMany(c, actor))
        : Promise.resolve<string[]>([]),
      letterIds.length > 0 && this.letterRefs
        ? chunkedVisible(letterIds, (c) => this.letterRefs!.visibleForMany(c, actor))
        : Promise.resolve<string[]>([]),
      projectIds.length > 0 && this.projectReader
        ? chunkedVisible(projectIds, async (c) => {
            const refs = await this.projectReader!.refsFor(actor, c);
            return new Set(refs.map((r) => r.id));
          })
        : Promise.resolve<string[]>([]),
    ]);

    const branches: Prisma.Sql[] = [];
    if (visTasks.length > 0) {
      branches.push(
        Prisma.sql`(tr."entity_kind" = 'task' AND tr."entity_id" = ANY(${visTasks}::uuid[]))`,
      );
    }
    if (visLetters.length > 0) {
      branches.push(
        Prisma.sql`(tr."entity_kind" = 'letter' AND tr."entity_id" = ANY(${visLetters}::uuid[]))`,
      );
    }
    if (visProjects.length > 0) {
      branches.push(
        Prisma.sql`(tr."entity_kind" = 'project' AND tr."entity_id" = ANY(${visProjects}::uuid[]))`,
      );
    }
    if (branches.length === 0) return [Prisma.sql`false`];
    return [Prisma.sql`(${Prisma.join(branches, ' OR ')})`];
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
    const rbac = await this.buildRbacSql(actor, 'task', bounds.from, bounds.to);
    const clauses: Prisma.Sql[] = [
      ...rbac,
      Prisma.sql`tr."entity_kind" = 'task'`,
      ...(bounds.from
        ? [Prisma.sql`tr."created_at" >= ${bounds.from} AND tr."created_at" <= ${bounds.to}`]
        : []),
    ];
    const whereSql = Prisma.join(clauses, ' AND ');

    if (query.metric === 'tasks_return_count') {
      const rows = await runWithBiTimeout(
        this.prisma,
        (tx) =>
          tx.$queryRaw<{ cnt: number }[]>`
          SELECT COUNT(*)::int AS cnt
          FROM "transition_records" tr
          WHERE ${whereSql} AND tr."record_kind" = 'return'
        `,
      );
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
      const rows = await runWithBiTimeout(
        this.prisma,
        (tx) =>
          tx.$queryRaw<{ stage_name: string; avg_hours: number }[]>`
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
        `,
      );
      if (rows.length === 0) return { status: 'empty', generatedAt, data: null };
      const points: ChartPoint[] = rows.map((r) => ({
        key: r.stage_name,
        label: r.stage_name,
        value: Number(r.avg_hours ?? 0),
      }));
      return { status: 'ok', generatedAt, data: { kind: 'chart', unit: 'ч', points } };
    }

    return { status: 'empty', generatedAt, data: null };
  }

  async executeBuilderQuery(query: WidgetQueryBody, actor: AuthUser): Promise<WidgetQueryResult> {
    const period = 'period' in query ? query.period : '30d';
    const customRange = 'customRange' in query ? query.customRange : undefined;
    const bounds = resolvePeriodBounds(period, new Date(), customRange);
    const rbac = await this.buildRbacSql(actor, undefined, bounds.from, bounds.to);
    return executeBiBuilderQuery(this.prisma, query, TRANSITIONS_BI_SPEC, rbac, bounds);
  }

  async drillDown(body: DrilldownQueryBody, actor: AuthUser): Promise<DrilldownResponse> {
    const period = 'period' in body.query ? body.query.period : '30d';
    const customRange = 'customRange' in body.query ? body.query.customRange : undefined;
    const bounds = resolvePeriodBounds(period, new Date(), customRange);
    const rbac = await this.buildRbacSql(actor, undefined, bounds.from, bounds.to);
    return executeBiDrilldown(this.prisma, body, TRANSITIONS_BI_SPEC, rbac, bounds);
  }

  async describeSchema(): Promise<BiBuilderEntitySchemaMeta[]> {
    return [buildBiEntitySchema(TRANSITIONS_BI_SPEC)];
  }
}
