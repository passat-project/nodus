import {
  Permission,
  type AuthUser,
  type BiBuilderEntitySchemaMeta,
  type ChartPoint,
  type DashboardScopeContext,
  type DrilldownQueryBody,
  type DrilldownResponse,
  type WidgetQueryBody,
  type WidgetQueryResult,
} from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import type { PrismaService } from '../../../core/database/prisma.service.js';
import {
  executeBiBuilderQuery,
  executeBiDrilldown,
} from '../../../core/lists/bi-query-executor.js';
import {
  buildBiEntitySchema,
  type BiCfDef,
  type BiEntitySqlSpec,
} from '../../../core/lists/bi-query-sql.js';
import { resolvePeriodBounds, weekBucketStart } from '../../../core/ports/dashboard-period.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';

/** Загружает кастомные поля писем для `cf.*` в конструкторе. */
async function loadLetterCfDefs(prisma: PrismaService): Promise<Map<string, BiCfDef>> {
  const rows = await prisma.fieldDefinition.findMany({
    select: { id: true, name: true, type: true },
    take: 200,
  });
  return new Map(
    rows.map((r) => [r.id, { id: r.id, name: r.name, type: r.type as BiCfDef['type'] }]),
  );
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
  if (!scopeContext || scopeContext.kind === 'company') return null;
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

/** SQL-предикат конфиденциальности и рамки писем (зеркало `LettersQueryService`, I8). */
export function buildLettersRbacSql(
  actor: AuthUser,
  scopeProjectIds: string[] | null,
): Prisma.Sql[] {
  const parts: Prisma.Sql[] = [
    Prisma.sql`l."deleted_at" IS NULL`,
    Prisma.sql`l."registered_at" IS NOT NULL`,
  ];
  if (!actor.permissions.includes(Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL)) {
    parts.push(Prisma.sql`(
      l."confidential" = false
      OR l."addressee_id" = ${actor.id}::uuid
      OR l."registrar_id" = ${actor.id}::uuid
      OR EXISTS (
        SELECT 1 FROM "letter_participants" lp
        WHERE lp."letter_id" = l."id" AND lp."user_id" = ${actor.id}::uuid
      )
    )`);
  }
  if (scopeProjectIds !== null) {
    if (scopeProjectIds.length === 0) {
      parts.push(Prisma.sql`false`);
    } else {
      parts.push(Prisma.sql`l."project_id" = ANY(${scopeProjectIds}::uuid[])`);
    }
  }
  return parts;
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

  // Обе метрики читают собственные проекции `letters` (I3, без JOIN к чужой таблице `tasks`).
  if (metric === 'letters_assignments_completion') {
    const rows = await prisma.$queryRaw<{ total: number; closed: number }[]>`
      SELECT
        COALESCE(SUM(l."assignments_total"), 0)::int AS total,
        COALESCE(SUM(l."assignments_closed"), 0)::int AS closed
      FROM "letters" l
      WHERE ${whereSql}
    `;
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

  // `letters_spent_hours` — суммарные часы поручений из проекции видимых писем.
  const rows = await prisma.$queryRaw<{ minutes: number }[]>`
    SELECT COALESCE(SUM(l."assignments_spent_minutes"), 0)::int AS minutes
    FROM "letters" l
    WHERE ${whereSql}
  `;
  const hours = Math.round(((rows[0]?.minutes ?? 0) / 60) * 10) / 10;
  return {
    status: 'ok',
    generatedAt,
    data: { kind: 'kpi', value: hours, unit: 'ч', previousValue: null, deltaPercent: null },
  };
}

/** Выполняет No-Code BI-конструктор по письмам под RLS актёра. */
export async function executeLettersBuilder(
  prisma: PrismaService,
  query: WidgetQueryBody,
  actor: AuthUser,
  projectReader?: ProjectReader,
): Promise<WidgetQueryResult> {
  const [cfDefs, viewScope] = await Promise.all([
    loadLetterCfDefs(prisma),
    projectReader ? projectReader.viewScopeFor(actor) : Promise.resolve(null),
  ]);
  const spec = buildLettersSqlSpec(cfDefs, viewScope?.hiddenProjectIds);
  const scopeContext = 'scopeContext' in query ? query.scopeContext : undefined;
  const scopeProjectIds = await resolveLetterScopeProjectIds(scopeContext, actor, projectReader);
  const rbacSql = buildLettersRbacSql(actor, scopeProjectIds);
  const period = 'period' in query ? query.period : '30d';
  const customRange = 'customRange' in query ? query.customRange : undefined;
  const bounds = resolvePeriodBounds(period, new Date(), customRange);
  return executeBiBuilderQuery(prisma, query, spec, rbacSql, bounds);
}

/** Выполняет Drill-down по письмам под RLS актёра. */
export async function executeLettersDrilldown(
  prisma: PrismaService,
  body: DrilldownQueryBody,
  actor: AuthUser,
  projectReader?: ProjectReader,
): Promise<DrilldownResponse> {
  const [cfDefs, viewScope] = await Promise.all([
    loadLetterCfDefs(prisma),
    projectReader ? projectReader.viewScopeFor(actor) : Promise.resolve(null),
  ]);
  const spec = buildLettersSqlSpec(cfDefs, viewScope?.hiddenProjectIds);
  const scopeContext = 'scopeContext' in body.query ? body.query.scopeContext : undefined;
  const scopeProjectIds = await resolveLetterScopeProjectIds(scopeContext, actor, projectReader);
  const rbacSql = buildLettersRbacSql(actor, scopeProjectIds);
  const period = 'period' in body.query ? body.query.period : '30d';
  const customRange = 'customRange' in body.query ? body.query.customRange : undefined;
  const bounds = resolvePeriodBounds(period, new Date(), customRange);
  const extra: Prisma.Sql[] = [];
  if (body.dimension === 'letterDirection' && body.bucketKey) {
    extra.push(Prisma.sql`l."direction" = ${body.bucketKey}`);
  }
  return executeBiDrilldown(prisma, body, spec, rbacSql, bounds, extra);
}

/** Схема сущности `letters` для конструктора. */
export async function describeLettersSchemas(
  prisma: PrismaService,
): Promise<BiBuilderEntitySchemaMeta[]> {
  const cfDefs = await loadLetterCfDefs(prisma);
  return [buildBiEntitySchema(buildLettersSqlSpec(cfDefs, []))];
}

/** Вычисляет понедельный тренд регистрации писем (`letters_trend`, лимит 10k строк). */
export async function computeLettersTrend(
  prisma: PrismaService,
  base: Prisma.LetterWhereInput,
  from: Date | null,
  to: Date,
  generatedAt: string,
): Promise<WidgetQueryResult> {
  const rows = await prisma.letter.findMany({
    where: { AND: [base, ...(from ? [{ registeredAt: { gte: from, lte: to } }] : [])] },
    select: { registeredAt: true },
    orderBy: { registeredAt: 'desc' },
    take: 10_000,
  });
  if (rows.length === 0) return { status: 'empty', generatedAt, data: null };
  const buckets = new Map<string, { label: string; value: number }>();
  for (const row of rows) {
    if (!row.registeredAt) continue;
    const b = weekBucketStart(row.registeredAt);
    const existing = buckets.get(b.key);
    if (existing) existing.value += 1;
    else buckets.set(b.key, { label: b.label, value: 1 });
  }
  const points: ChartPoint[] = [...buckets.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, item]) => ({ key, label: item.label, value: item.value }));
  return { status: 'ok', generatedAt, data: { kind: 'chart', points, total: rows.length } };
}

/** График распределения писем по направлению (`letters_by_direction`). */
export async function computeLettersByDirection(
  prisma: PrismaService,
  base: Prisma.LetterWhereInput,
  from: Date | null,
  to: Date,
  generatedAt: string,
): Promise<WidgetQueryResult> {
  const grouped = await prisma.letter.groupBy({
    by: ['direction'],
    where: { AND: [base, ...(from ? [{ registeredAt: { gte: from, lte: to } }] : [])] },
    _count: { _all: true },
  });
  if (grouped.length === 0) return { status: 'empty', generatedAt, data: null };
  const points: ChartPoint[] = grouped.map((r) => ({
    key: r.direction,
    label: r.direction === 'incoming' ? 'Входящие' : 'Исходящие',
    value: r._count._all,
  }));
  return {
    status: 'ok',
    generatedAt,
    data: { kind: 'chart', points, total: points.reduce((a, b) => a + b.value, 0) },
  };
}
