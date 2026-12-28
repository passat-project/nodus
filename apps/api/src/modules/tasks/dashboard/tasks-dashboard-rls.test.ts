import { describe, expect, it, vi } from 'vitest';
import type { WidgetQueryBody } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import type { PrismaService } from '../../../core/database/prisma.service.js';
import { resolveBiField } from '../../../core/lists/bi-query-sql.js';
import type { Viewer } from '../access/task-visibility.js';
import {
  executeTasksBuilder,
  executeTasksDrilldown,
  loadTaskCfDefs,
} from './tasks-dashboard-builder.provider.js';

const P_VISIBLE = '00000000-0000-4000-8000-000000000101';
const P_HIDDEN = '00000000-0000-4000-8000-000000000102';

const REGULAR_VIEWER: Viewer = {
  id: '00000000-0000-4000-8000-000000000001',
  permissions: [],
  subordinateIds: ['00000000-0000-4000-8000-000000000002'],
  visibleProjectIds: [P_VISIBLE],
  hiddenProjectIds: [P_HIDDEN],
};

/** Создаёт мок PrismaService с перехватом `$queryRaw` для проверки сгенерированного SQL. */
function makePrismaSpy(rawRows: unknown[] = []) {
  const queries: Array<{ sql: string; values: unknown[] }> = [];
  const queryRaw = vi.fn(async (first: unknown, ...rest: unknown[]) => {
    const q = Array.isArray(first)
      ? Prisma.sql(first as unknown as TemplateStringsArray, ...rest)
      : (first as Prisma.Sql);
    queries.push({ sql: q.sql, values: [...q.values] });
    return rawRows;
  });
  const prisma = {
    fieldDefinition: { findMany: vi.fn(async () => []) },
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        $executeRaw: vi.fn(async () => 0),
        $executeRawUnsafe: vi.fn(async () => 0),
        $queryRaw: queryRaw,
      }),
    ),
    $queryRaw: queryRaw,
  } as unknown as PrismaService;
  return { prisma, queries };
}

/** Регрессионные тесты 4-уровневой RLS, drill-down трудозатрат и маскировки скрытых проектов (#1843, #1794). */
describe('tasks-dashboard RLS и drill-down трудозатрат (#1843)', () => {
  it('executeTasksDrilldown направляет готовые метрики трудозатрат в time_entries с 4-уровневой RLS и скрывает hiddenProjectIds', async () => {
    const { prisma, queries } = makePrismaSpy([
      { id: 'task-1', title: 'Задача', subtitle: 'Иван', _total: 1 },
    ]);
    const presetQuery: WidgetQueryBody = {
      kind: 'kpi',
      source: 'tasks',
      metric: 'labor_hours_total',
      period: 'today',
    };
    const res = await executeTasksDrilldown(
      prisma,
      { query: presetQuery, dimension: 'userId', bucketKey: REGULAR_VIEWER.id, limit: 20 },
      REGULAR_VIEWER,
      null,
      null,
      [],
      true,
    );
    expect(res.title).toBe('Трудозатраты');
    expect(queries[0]?.sql).toContain('"time_entries" te');
    expect(queries[0]?.sql).toContain('te."task_id" IS NOT NULL');
    expect(queries[0]?.sql).toContain('te."user_id"::text =');
    expect(queries[0]?.sql).toContain('te."date" >=');

    // Попытка drill-down по скрытому проекту даёт fail-closed false.
    queries.length = 0;
    await executeTasksDrilldown(
      prisma,
      {
        query: { kind: 'chart', source: 'tasks', metric: 'projects_top_hours', period: '30d' },
        dimension: 'projectId',
        bucketKey: P_HIDDEN,
        limit: 20,
      },
      REGULAR_VIEWER,
      null,
      null,
    );
    expect(queries[0]?.sql).toContain('false');

    // Измерение weekStart фильтрует по календарным датам te."date".
    queries.length = 0;
    await executeTasksDrilldown(
      prisma,
      {
        query: { kind: 'chart', source: 'tasks', metric: 'labor_hours_trend', period: '30d' },
        dimension: 'weekStart',
        bucketKey: '2026-12-21',
        limit: 20,
      },
      REGULAR_VIEWER,
      null,
      null,
    );
    expect(queries[0]?.sql).toContain('te."date" >=');
    expect(queries[0]?.values).toContain('2026-12-21');

    // Невалидная дата в weekStart возвращает fail-closed false без RangeError/500.
    queries.length = 0;
    await executeTasksDrilldown(
      prisma,
      {
        query: { kind: 'chart', source: 'tasks', metric: 'labor_hours_trend', period: '30d' },
        dimension: 'weekStart',
        bucketKey: '__empty__',
        limit: 20,
      },
      REGULAR_VIEWER,
      null,
      null,
    );
    expect(queries[0]?.sql).toContain('false');
  });

  it('buildTasksSqlSpec и buildTimeEntriesSqlSpec маскируют hiddenProjectIds и применяют 4-уровневую RLS для spentHours', async () => {
    const { prisma, queries } = makePrismaSpy([{ val: 120 }]);
    const spentQuery: WidgetQueryBody = {
      kind: 'chart',
      source: 'tasks',
      metric: 'tasks_total',
      period: '30d',
      builderQuery: {
        entity: 'tasks',
        groupBy: { field: 'projectId' },
        measures: [{ fn: 'sum', field: 'spentHours' }],
        where: [],
        sortBy: 'value_desc',
        limit: 10,
      },
    };
    // Обычный сотрудник: скрытый проект замаскирован CASE WHEN ... THEN NULL, а spentHours идёт через подзапрос time_entries.
    await executeTasksBuilder(prisma, spentQuery, REGULAR_VIEWER, null, null, [], false);
    expect(queries[0]?.sql).toContain('CASE WHEN t."project_id" = ANY(');
    expect(queries[0]?.sql).toContain('FROM "time_entries" te_rls');
    expect(queries[0]?.sql).toContain('te_rls."user_id" = ANY(');

    // ГИП проекта P_VISIBLE получает CASE WHEN t."project_id" = ANY(...) для управляемого проекта (с учётом живых таймеров, #1974).
    queries.length = 0;
    await executeTasksBuilder(prisma, spentQuery, REGULAR_VIEWER, null, null, [P_VISIBLE], false);
    expect(queries[0]?.sql).toContain('CASE WHEN t."project_id" = ANY(');
    expect(queries[0]?.sql).toContain('THEN (COALESCE(t."spent_minutes", 0) +');
    expect(queries[0]?.sql).toContain('FROM "time_entries" te_open');

    // В time_entries скрытый проект также маскируется в CASE WHEN и hiddenProjectIds прокинут в spec.
    queries.length = 0;
    const teProjQuery: WidgetQueryBody = {
      kind: 'chart',
      source: 'tasks',
      metric: 'labor_by_user',
      period: '30d',
      builderQuery: {
        entity: 'time_entries',
        groupBy: { field: 'projectId' },
        measures: [{ fn: 'sum', field: 'minutes' }],
        where: [],
        sortBy: 'value_desc',
        limit: 10,
      },
    };
    await executeTasksBuilder(prisma, teProjQuery, REGULAR_VIEWER, null, null, [], true);
    expect(queries[0]?.sql).toContain('CASE WHEN COALESCE(te."project_id", t."project_id") = ANY(');
  });

  it('loadTaskCfDefs передаёт settings.multiple в BiCfDef, чтобы resolveBiField строил multiSelectJsonExpr (#1897)', async () => {
    const cfProjMulti = '339e4ed8-35c0-4595-b18d-bab20ac3c0ea';
    const prisma = {
      fieldDefinition: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: cfProjMulti,
            name: 'Проект переработки',
            type: 'project',
            settings: { multiple: true },
          },
        ]),
      },
    } as unknown as PrismaService;
    const cfDefs = await loadTaskCfDefs(prisma);
    expect(prisma.fieldDefinition.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ settings: true }),
      }),
    );
    const def = cfDefs.get(cfProjMulti);
    expect(def?.settings).toEqual({ multiple: true });

    const field = resolveBiField(`cf.${cfProjMulti}`, {
      entity: 'tasks',
      label: 'Задачи',
      fromSql: Prisma.sql`"tasks" t`,
      idExpr: Prisma.sql`t."id"`,
      titleExpr: Prisma.sql`t."title"`,
      drilldownEntityKind: 'task',
      columns: {},
      cfColumn: Prisma.sql`t."custom_fields"`,
      cfDefs,
      hiddenProjectIds: [],
    });
    expect(field.multiSelectJsonExpr).toBeDefined();
  });
});
