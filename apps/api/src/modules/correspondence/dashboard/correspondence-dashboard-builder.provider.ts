import type {
  AuthUser,
  BiBuilderEntitySchemaMeta,
  DashboardScopeContext,
  DrilldownQueryBody,
  DrilldownResponse,
  WidgetQueryBody,
  WidgetQueryResult,
} from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import type { PrismaService } from '../../../core/database/prisma.service.js';
import {
  executeBiBuilderQuery,
  executeBiDrilldown,
} from '../../../core/lists/bi-query-executor.js';
import { toBiCfDef } from '../../../core/lists/bi-query-multi-split.js';
import {
  buildBiEntitySchema,
  runWithBiTimeout,
  type BiCfDef,
  type BiEntitySqlSpec,
} from '../../../core/lists/bi-query-sql.js';
import { resolvePeriodBounds } from '../../../core/ports/dashboard-period.js';
import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import { buildLettersRbacSql } from './correspondence-dashboard-rbac.js';

export { buildLettersRbacSql };

/** Загружает кастомные поля писем для `cf.*` в конструкторе через порт реестра (I3, включая `settings.multiple`). */
async function loadLetterCfDefs(
  prisma: PrismaService,
  customFields?: CustomFieldRegistry,
): Promise<Map<string, BiCfDef>> {
  if (customFields) {
    return new Map((await customFields.definitions()).map((d) => [d.id, toBiCfDef(d)]));
  }
  const rows = await prisma.fieldDefinition.findMany({
    select: { id: true, name: true, type: true, settings: true },
    orderBy: { id: 'asc' },
    take: 1000,
  });
  return new Map(rows.map((r) => [r.id, toBiCfDef(r)]));
}

/** SQL-спецификация сущности `letters` для No-Code BI-конструктора и Drill-down. */
export function buildLettersSqlSpec(
  cfDefs: ReadonlyMap<string, BiCfDef>,
  hiddenProjectIds?: readonly string[],
): BiEntitySqlSpec {
  return {
    entity: 'letters',
    label: 'Корреспонденция',
    fromSql: Prisma.sql`
      "letters" l
      LEFT JOIN "users" u_addr ON u_addr."id" = l."addressee_id"
      LEFT JOIN "counterparties" cp ON cp."id" = l."counterparty_id"
      LEFT JOIN "workflow_stages" ws ON ws."id" = l."stage_id"
    `,
    idExpr: Prisma.sql`l."id"`,
    titleExpr: Prisma.sql`COALESCE(NULLIF(btrim(l."subject"), ''), l."reg_number", 'Письмо')`,
    subtitleExpr: Prisma.sql`COALESCE(l."reg_number", '')`,
    dateExpr: Prisma.sql`l."registered_at"`,
    drilldownEntityKind: 'letter',
    columns: {
      regNumber: {
        key: 'regNumber',
        label: 'Рег. номер',
        type: 'text',
        expr: Prisma.sql`l."reg_number"`,
        groupable: false,
        aggregatable: false,
      },
      subject: {
        key: 'subject',
        label: 'Тема',
        type: 'text',
        expr: Prisma.sql`l."subject"`,
        groupable: false,
        aggregatable: false,
      },
      direction: {
        key: 'direction',
        label: 'Направление',
        type: 'enum',
        expr: Prisma.sql`l."direction"`,
        labelExpr: Prisma.sql`CASE WHEN l."direction" = 'incoming' THEN 'Входящие' ELSE 'Исходящие' END`,
        groupable: true,
        aggregatable: false,
      },
      status: {
        key: 'status',
        label: 'Статус',
        type: 'enum',
        expr: Prisma.sql`l."system_state"`,
        groupable: true,
        aggregatable: false,
      },
      stageId: {
        key: 'stageId',
        label: 'Этап маршрута',
        type: 'stage',
        expr: Prisma.sql`l."stage_id"`,
        labelExpr: Prisma.sql`COALESCE(ws."name", 'Статус')`,
        groupable: true,
        aggregatable: false,
      },
      addresseeId: {
        key: 'addresseeId',
        label: 'Адресат',
        type: 'user',
        expr: Prisma.sql`l."addressee_id"`,
        labelExpr: Prisma.sql`COALESCE(u_addr."display_name", 'Не указан')`,
        groupable: true,
        aggregatable: false,
      },
      counterpartyId: {
        key: 'counterpartyId',
        label: 'Контрагент',
        type: 'text',
        expr: Prisma.sql`l."counterparty_id"`,
        labelExpr: Prisma.sql`COALESCE(cp."short_name", 'Без контрагента')`,
        groupable: true,
        aggregatable: false,
      },
      registeredAt: {
        key: 'registeredAt',
        label: 'Дата регистрации',
        type: 'date',
        expr: Prisma.sql`l."registered_at"`,
        groupable: true,
        aggregatable: false,
      },
    },
    cfColumn: Prisma.sql`l."custom_fields"`,
    cfDefs,
    ...(hiddenProjectIds !== undefined ? { hiddenProjectIds } : {}),
  };
}

/** Разрешает видимые ID проектов для `scopeContext` писем без утечки секретных проектов (I8, fail-closed). */
export async function resolveLetterScopeProjectIds(
  scopeContext: DashboardScopeContext | undefined,
  actor: AuthUser,
  projectReader?: ProjectReader,
): Promise<string[] | null> {
  if (!scopeContext || scopeContext.kind === 'company' || scopeContext.kind === 'personal') {
    return null;
  }
  if (!projectReader) return [];
  if (scopeContext.kind === 'project') {
    if (!scopeContext.projectId) return [];
    const refs = await projectReader.refsFor(actor, [scopeContext.projectId]);
    return refs.map((r) => r.id);
  }
  if (scopeContext.kind === 'portfolio') {
    if (!scopeContext.portfolioId || !projectReader.visibleProjectIdsInPortfolio) return [];
    return projectReader.visibleProjectIdsInPortfolio(actor, scopeContext.portfolioId);
  }
  return [];
}

/** Новые метрики корреспонденции: `letters_assignments_completion` и `letters_spent_hours`. */
export async function executeLetterExtendedMetric(
  prisma: PrismaService,
  metric: string,
  rbacSql: readonly Prisma.Sql[],
  from: Date | null,
  to: Date,
  generatedAt: string,
): Promise<WidgetQueryResult | null> {
  if (metric !== 'letters_assignments_completion' && metric !== 'letters_spent_hours') return null;

  const clauses = [...rbacSql];
  if (from) clauses.push(Prisma.sql`l."registered_at" >= ${from} AND l."registered_at" <= ${to}`);
  const whereSql = Prisma.join(clauses, ' AND ');

  // Обе метрики читают собственные проекции `letters` (I3, без JOIN к чужой таблице `tasks`) под BI-таймаутом.
  if (metric === 'letters_assignments_completion') {
    const rows = await runWithBiTimeout(
      prisma,
      (tx) => tx.$queryRaw<{ total: number; closed: number }[]>`
        SELECT
          COALESCE(SUM(l."assignments_total"), 0)::int AS total,
          COALESCE(SUM(l."assignments_closed"), 0)::int AS closed
        FROM "letters" l
        WHERE ${whereSql}
      `,
    );
    const total = rows[0]?.total ?? 0;
    const closed = rows[0]?.closed ?? 0;
    const value = total > 0 ? Math.round((closed / total) * 1000) / 10 : 0;
    return {
      status: 'ok',
      generatedAt,
      data: {
        kind: 'kpi',
        value,
        unit: '%',
        previousValue: null,
        deltaPercent: null,
        hint: total > 0 ? `Выполнено ${closed} из ${total}` : undefined,
      },
    };
  }

  // `letters_spent_hours` — суммарные трудозатраты поручений в точных минутах (#2070).
  const rows = await runWithBiTimeout(
    prisma,
    (tx) => tx.$queryRaw<{ minutes: number }[]>`
      SELECT COALESCE(SUM(l."assignments_spent_minutes"), 0)::int AS minutes
      FROM "letters" l
      WHERE ${whereSql}
    `,
  );
  const minutes = Math.round(rows[0]?.minutes ?? 0);
  return {
    status: 'ok',
    generatedAt,
    data: {
      kind: 'kpi',
      value: minutes,
      valueFormat: 'duration_minutes',
      previousValue: null,
      deltaPercent: null,
    },
  };
}

/** Собирает `BiEntitySqlSpec` и RBAC-контекст писем с per-actor `hiddenProjectIds` (#1616). */
async function prepareLettersContext(
  prisma: PrismaService,
  query: WidgetQueryBody,
  actor: AuthUser,
  projectReader?: ProjectReader,
  customFields?: CustomFieldRegistry,
) {
  const scopeContext = 'scopeContext' in query ? query.scopeContext : undefined;
  const [cfDefs, viewScope, scopeProjectIds] = await Promise.all([
    loadLetterCfDefs(prisma, customFields),
    projectReader ? projectReader.viewScopeFor(actor) : Promise.resolve(null),
    resolveLetterScopeProjectIds(scopeContext, actor, projectReader),
  ]);
  const period = 'period' in query ? query.period : '30d';
  const customRange = 'customRange' in query ? query.customRange : undefined;
  return {
    spec: buildLettersSqlSpec(cfDefs, viewScope?.hiddenProjectIds),
    rbacSql: buildLettersRbacSql(
      actor,
      scopeProjectIds,
      undefined,
      undefined,
      viewScope?.hiddenProjectIds,
    ),
    bounds: resolvePeriodBounds(period, new Date(), customRange),
  };
}

/** Выполняет No-Code BI-конструктор по письмам под RLS актёра. */
export async function executeLettersBuilder(
  prisma: PrismaService,
  query: WidgetQueryBody,
  actor: AuthUser,
  projectReader?: ProjectReader,
  customFields?: CustomFieldRegistry,
): Promise<WidgetQueryResult> {
  const { spec, rbacSql, bounds } = await prepareLettersContext(
    prisma,
    query,
    actor,
    projectReader,
    customFields,
  );
  return executeBiBuilderQuery(prisma, query, spec, rbacSql, bounds);
}

/** Выполняет Drill-down по письмам под RLS актёра. */
export async function executeLettersDrilldown(
  prisma: PrismaService,
  body: DrilldownQueryBody,
  actor: AuthUser,
  projectReader?: ProjectReader,
  customFields?: CustomFieldRegistry,
): Promise<DrilldownResponse> {
  const { spec, rbacSql, bounds } = await prepareLettersContext(
    prisma,
    body.query,
    actor,
    projectReader,
    customFields,
  );
  const extra: Prisma.Sql[] = [];
  if (body.dimension === 'letterDirection' && body.bucketKey) {
    extra.push(Prisma.sql`l."direction" = ${body.bucketKey}`);
  }
  if (body.dimension === 'letterStageId' && body.bucketKey) {
    // Fail-closed: невалидный UUID стадии не должен снимать фильтр и отдавать все письма (#1919).
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.bucketKey)) {
      extra.push(Prisma.sql`l."stage_id" = ${body.bucketKey}::uuid`);
    } else {
      extra.push(Prisma.sql`false`);
    }
  }
  return executeBiDrilldown(prisma, body, spec, rbacSql, bounds, extra);
}

/** Схема сущности `letters` для конструктора. */
export async function describeLettersSchemas(
  prisma: PrismaService,
  customFields?: CustomFieldRegistry,
): Promise<BiBuilderEntitySchemaMeta[]> {
  const cfDefs = await loadLetterCfDefs(prisma, customFields);
  return [buildBiEntitySchema(buildLettersSqlSpec(cfDefs, []))];
}

export {
  computeLettersByDirection,
  computeLettersByStage,
  computeLettersTrend,
} from './correspondence-dashboard-charts.provider.js';
