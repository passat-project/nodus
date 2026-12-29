import {
  Permission,
  type BiBuilderEntitySchemaMeta,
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
import { buildBiEntitySchema } from '../../../core/lists/bi-query-sql.js';
import {
  resolvePeriodBounds,
  resolveWeekBounds,
  toCompanyDateBounds,
} from '../../../core/ports/dashboard-period.js';
import { visibleTasksSql, type Viewer } from '../access/task-visibility.js';
import { TIME_ENTRY_METRICS } from './tasks-dashboard-filters.js';
import {
  buildTasksSqlSpec,
  buildTimeEntriesSqlSpec,
  loadTaskCfDefs,
} from './tasks-dashboard-specs.provider.js';

export {
  buildTasksSqlSpec,
  buildTimeEntriesSqlSpec,
  loadTaskCfDefs,
} from './tasks-dashboard-specs.provider.js';

/**
 * Строит канонический SQL-предикат видимости задач (`visibleTasksSql(viewer, scope, 't')` +
 * гейт закрытых типов `visibleTypeIds` + рамка `scopeProjectIds`, I8).
 */
export function buildTasksRbacSql(
  viewer: Viewer,
  visibleTypeIds: readonly string[] | null,
  scopeProjectIds: string[] | null,
  scope: 'mine' | 'all' = 'all',
): Prisma.Sql[] {
  const parts: Prisma.Sql[] = [visibleTasksSql(viewer, scope, 't')];
  if (visibleTypeIds !== null) {
    // Совпадает с `typeGate` в `TasksDashboardProvider.visibleWhere` (без `workflow.manage`).
    const typeMatch =
      visibleTypeIds.length > 0
        ? Prisma.sql`t."type_id" = ANY(${[...visibleTypeIds]}::uuid[]) OR `
        : Prisma.empty;
    parts.push(Prisma.sql`(
      ${typeMatch}t."creator_id" = ${viewer.id}::uuid
      OR t."assignee_id" = ${viewer.id}::uuid
      OR EXISTS (
        SELECT 1 FROM "task_participants" tp
        WHERE tp."task_id" = t."id" AND tp."user_id" = ${viewer.id}::uuid
      )
    )`);
  }
  if (scopeProjectIds !== null) {
    if (scopeProjectIds.length === 0) {
      parts.push(Prisma.sql`false`);
      return parts;
    }
    parts.push(Prisma.sql`t."project_id" = ANY(${scopeProjectIds}::uuid[])`);
  }
  return parts;
}

/**
 * Строит SQL-предикат видимости `time_entries` (`te`) с 4-уровневой RLS (Harvest/Tempo/Clockify, #1843, I8):
 * - при `personalOnly` — строго `te.user_id = viewer.id` (рамка «Только мои данные»);
 * - иначе без `task.view_all` — только свои списания, списания подчинённых или участников проектов руководства (ГИП/помощник);
 * - привязанная задача всегда проходит `tasksRbac`, а прямые списания без `task_id` — гейт `hiddenProjectIds`.
 */
export function buildTimeEntriesRbacSql(
  viewer: Viewer,
  tasksRbac: readonly Prisma.Sql[],
  scopeProjectIds: string[] | null,
  supervisedProjectIds: readonly string[] = [],
  personalOnly = false,
): Prisma.Sql[] {
  // Включаем ручные записи, закрытые и открытые (идущие/на паузе) таймеры —
  // эффективные минуты открытого таймера считаются на лету в SQL (#1974).
  const parts: Prisma.Sql[] = [];
  if (scopeProjectIds !== null) {
    parts.push(
      scopeProjectIds.length === 0
        ? Prisma.sql`false`
        : Prisma.sql`COALESCE(te."project_id", t."project_id") = ANY(${scopeProjectIds}::uuid[])`,
    );
  }
  if (personalOnly) {
    parts.push(Prisma.sql`te."user_id" = ${viewer.id}::uuid`);
  } else if (!viewer.permissions.includes(Permission.TASK_VIEW_ALL)) {
    const userIds = [viewer.id, ...viewer.subordinateIds];
    const supProjects =
      supervisedProjectIds.length > 0
        ? Prisma.sql` OR COALESCE(te."project_id", t."project_id") = ANY(${[...supervisedProjectIds]}::uuid[])`
        : Prisma.empty;
    parts.push(Prisma.sql`(te."user_id" = ANY(${userIds}::uuid[])${supProjects})`);
  }
  // Для записей, привязанных к задаче, задача обязана проходить полный RLS `tasksRbac`.
  const taskAllowed =
    tasksRbac.length > 0
      ? Prisma.sql`(te."task_id" IS NOT NULL AND (${Prisma.join(tasksRbac, ' AND ')}))`
      : Prisma.sql`false`;
  // Для списаний без `task_id` — строгая проверка скрытых проектов (авторство уже ограничено выше).
  const noTaskParts: Prisma.Sql[] = [Prisma.sql`te."task_id" IS NULL`];
  if (viewer.hiddenProjectIds.length > 0) {
    const hidden = [...viewer.hiddenProjectIds];
    noTaskParts.push(
      Prisma.sql`(te."project_id" IS NULL OR NOT (te."project_id" = ANY(${hidden}::uuid[])))`,
    );
  }
  parts.push(Prisma.sql`(${taskAllowed} OR (${Prisma.join(noTaskParts, ' AND ')}))`);
  return parts;
}

/** Выполняет No-Code BI-конструктор для `tasks` и `time_entries`. */
export async function executeTasksBuilder(
  prisma: PrismaService,
  query: WidgetQueryBody,
  viewer: Viewer,
  visibleTypeIds: readonly string[] | null,
  scopeProjectIds: string[] | null,
  supervisedProjectIds: readonly string[] = [],
  personalOnly = false,
): Promise<WidgetQueryResult> {
  const bq =
    query.kind === 'pivot' || query.kind === 'table'
      ? query.builderQuery
      : 'builderQuery' in query
        ? query.builderQuery
        : undefined;
  const period = 'period' in query ? query.period : '30d';
  const customRange = 'customRange' in query ? query.customRange : undefined;
  const bounds = resolvePeriodBounds(period, new Date(), customRange);

  if (bq?.entity === 'time_entries') {
    const allTasksRbac = buildTasksRbacSql(viewer, visibleTypeIds, scopeProjectIds, 'all');
    const spec = buildTimeEntriesSqlSpec(viewer.hiddenProjectIds);
    const teRbac = buildTimeEntriesRbacSql(
      viewer,
      allTasksRbac,
      scopeProjectIds,
      supervisedProjectIds,
      personalOnly,
    );
    return executeBiBuilderQuery(prisma, query, spec, teRbac, bounds);
  }

  const rbacSql = buildTasksRbacSql(
    viewer,
    visibleTypeIds,
    scopeProjectIds,
    personalOnly ? 'mine' : 'all',
  );
  const cfDefs = await loadTaskCfDefs(prisma);
  const spec = buildTasksSqlSpec(cfDefs, viewer.hiddenProjectIds, {
    viewer,
    supervisedProjectIds,
    personalOnly,
  });
  return executeBiBuilderQuery(prisma, query, spec, rbacSql, bounds);
}

/** Выполняет Drill-down («Показать записи») для виджетов модуля `tasks` и `time_entries`. */
export async function executeTasksDrilldown(
  prisma: PrismaService,
  body: DrilldownQueryBody,
  viewer: Viewer,
  visibleTypeIds: readonly string[] | null,
  scopeProjectIds: string[] | null,
  supervisedProjectIds: readonly string[] = [],
  personalOnly = false,
): Promise<DrilldownResponse> {
  const bq =
    body.query.kind === 'pivot' || body.query.kind === 'table'
      ? body.query.builderQuery
      : 'builderQuery' in body.query
        ? body.query.builderQuery
        : undefined;
  const period = 'period' in body.query ? body.query.period : '30d';
  const customRange = 'customRange' in body.query ? body.query.customRange : undefined;
  const filters = 'filters' in body.query ? body.query.filters : undefined;
  const bounds = filters?.weekStart
    ? resolveWeekBounds(filters.weekStart)
    : resolvePeriodBounds(period, new Date(), customRange);
  const isTimeEntriesPreset =
    !bq && 'metric' in body.query && TIME_ENTRY_METRICS.has(body.query.metric);

  if (bq?.entity === 'time_entries' || isTimeEntriesPreset) {
    const allTasksRbac = buildTasksRbacSql(viewer, visibleTypeIds, scopeProjectIds, 'all');
    const spec = buildTimeEntriesSqlSpec(viewer.hiddenProjectIds);
    const teRbac = buildTimeEntriesRbacSql(
      viewer,
      allTasksRbac,
      scopeProjectIds,
      supervisedProjectIds,
      personalOnly,
    );
    // В drill-down (`drilldownEntityKind = 'task'`) исключаем записи без `task_id`, чтобы не было пустой карточки.
    const extra: Prisma.Sql[] = [Prisma.sql`te."task_id" IS NOT NULL`];
    if (isTimeEntriesPreset && body.bucketKey) {
      if (body.dimension === 'userId') {
        extra.push(Prisma.sql`te."user_id"::text = ${body.bucketKey}`);
      } else if (body.dimension === 'projectId') {
        const hiddenSet = new Set(viewer.hiddenProjectIds.map((id) => id.toLowerCase()));
        extra.push(
          hiddenSet.has(body.bucketKey.toLowerCase())
            ? Prisma.sql`false`
            : Prisma.sql`COALESCE(te."project_id", t."project_id")::text = ${body.bucketKey}`,
        );
      } else if (body.dimension === 'departmentId') {
        extra.push(
          body.bucketKey === 'no-department'
            ? Prisma.sql`u."department_id" IS NULL`
            : Prisma.sql`u."department_id"::text = ${body.bucketKey}`,
        );
      } else if (body.dimension === 'weekStart') {
        const isIsoDate = /^\d{4}-\d{2}-\d{2}$/.test(body.bucketKey);
        const [y, m, d] = isIsoDate ? body.bucketKey.split('-').map(Number) : [NaN, NaN, NaN];
        const parsed = isIsoDate ? new Date(Date.UTC(y!, m! - 1, d!)) : null;
        const isValidDate =
          parsed !== null &&
          Number.isFinite(parsed.getTime()) &&
          parsed.toISOString().slice(0, 10) === body.bucketKey;
        if (!isValidDate) {
          extra.push(Prisma.sql`false`);
        } else {
          const weekBounds = resolveWeekBounds(body.bucketKey);
          const dateBounds = toCompanyDateBounds(weekBounds.from, weekBounds.to);
          if (dateBounds.from) {
            const fromIso = dateBounds.from.toISOString().slice(0, 10);
            const toIso = dateBounds.to.toISOString().slice(0, 10);
            extra.push(Prisma.sql`te."date" >= ${fromIso}::date AND te."date" <= ${toIso}::date`);
          }
        }
      } else if (body.dimension === 'taskStatus') {
        extra.push(Prisma.sql`t."system_state" = ${body.bucketKey}`);
      } else if (body.dimension === 'taskPriority') {
        extra.push(Prisma.sql`t."priority" = ${body.bucketKey}`);
      }
    }
    return executeBiDrilldown(prisma, body, spec, teRbac, bounds, extra);
  }

  const rbacSql = buildTasksRbacSql(
    viewer,
    visibleTypeIds,
    scopeProjectIds,
    personalOnly ? 'mine' : 'all',
  );
  const cfDefs = await loadTaskCfDefs(prisma);
  const spec = buildTasksSqlSpec(cfDefs, viewer.hiddenProjectIds, {
    viewer,
    supervisedProjectIds,
    personalOnly,
  });
  const hasBuilderQuery = body.query.kind === 'pivot' || body.query.kind === 'table' || Boolean(bq);
  const extra: Prisma.Sql[] = [];
  if (!hasBuilderQuery && body.bucketKey) {
    if (body.dimension === 'taskStatus') {
      extra.push(Prisma.sql`t."system_state" = ${body.bucketKey}`);
    } else if (body.dimension === 'taskPriority') {
      extra.push(Prisma.sql`t."priority" = ${body.bucketKey}`);
    } else if (body.dimension === 'userId') {
      extra.push(Prisma.sql`t."assignee_id"::text = ${body.bucketKey}`);
    } else if (body.dimension === 'projectId') {
      const hiddenSet = new Set(viewer.hiddenProjectIds.map((id) => id.toLowerCase()));
      extra.push(
        hiddenSet.has(body.bucketKey.toLowerCase())
          ? Prisma.sql`false`
          : Prisma.sql`t."project_id"::text = ${body.bucketKey}`,
      );
    }
  }
  return executeBiDrilldown(prisma, body, spec, rbacSql, bounds, extra);
}

/** Схемы сущностей `tasks` и `time_entries` для No-Code BI-конструктора. */
export async function describeTasksSchemas(
  prisma: PrismaService,
): Promise<BiBuilderEntitySchemaMeta[]> {
  const cfDefs = await loadTaskCfDefs(prisma);
  return [
    // Схема метаданных без SQL-запроса: `[]` включает `cf.*(project)` в список полей конструктора.
    buildBiEntitySchema(buildTasksSqlSpec(cfDefs, [])),
    buildBiEntitySchema(buildTimeEntriesSqlSpec()),
  ];
}
