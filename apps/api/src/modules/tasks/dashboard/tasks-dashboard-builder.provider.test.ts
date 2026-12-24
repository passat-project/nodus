import { describe, expect, it, vi } from 'vitest';
import { Permission, type DrilldownQueryBody, type WidgetQueryBody } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import type { PrismaService } from '../../../core/database/prisma.service.js';
import type { Viewer } from '../access/task-visibility.js';
import {
  buildTasksRbacSql,
  buildTimeEntriesRbacSql,
  describeTasksSchemas,
  executeTasksBuilder,
  executeTasksDrilldown,
} from './tasks-dashboard-builder.provider.js';

const P_VISIBLE = '00000000-0000-4000-8000-000000000010';
const P_HIDDEN = '00000000-0000-4000-8000-000000000020';
const T_RESTRICTED = '00000000-0000-4000-8000-000000000030';
const T_VISIBLE = '00000000-0000-4000-8000-000000000031';
const CF_ID = '00000000-0000-4000-8000-000000000040';

/** Обычный сотрудник с ограниченным набором видимых проектов. */
const REGULAR_VIEWER: Viewer = {
  id: '00000000-0000-4000-8000-000000000001',
  permissions: [],
  subordinateIds: [],
  visibleProjectIds: [P_VISIBLE],
  hiddenProjectIds: [P_HIDDEN],
  restrictedTypeIds: [T_RESTRICTED],
};

/** Руководитель с правом просмотра всех задач, но со скрытым секретным проектом. */
const ADMIN_VIEWER: Viewer = {
  id: '00000000-0000-4000-8000-000000000002',
  permissions: [Permission.TASK_VIEW_ALL],
  subordinateIds: ['00000000-0000-4000-8000-000000000003'],
  visibleProjectIds: [P_VISIBLE],
  hiddenProjectIds: [P_HIDDEN],
  restrictedTypeIds: [T_RESTRICTED],
};

/** Разворачивает аргументы `$queryRaw` в плоскую пару `{ sql, values }`. */
function captureRaw(first: unknown, ...rest: unknown[]) {
  const q = Array.isArray(first)
    ? Prisma.sql(first as unknown as TemplateStringsArray, ...rest)
    : (first as Prisma.Sql);
  return { sql: q.sql, values: [...q.values] };
}

/** Мок Prisma для конструктора задач и перехвата SQL внутри `$transaction`. */
function makePrismaSpy(txRows: unknown[] = [{ val: 4, currencies: 0 }]) {
  const queries: { sql: string; values: unknown[] }[] = [];
  const tx = {
    $executeRawUnsafe: vi.fn().mockResolvedValue(0),
    $queryRaw: vi.fn().mockImplementation((first: unknown, ...rest: unknown[]) => {
      queries.push(captureRaw(first, ...rest));
      return Promise.resolve(txRows);
    }),
  };
  const findMany = vi.fn().mockResolvedValue([{ id: CF_ID, name: 'Смета', type: 'money' }]);
  const prisma = {
    fieldDefinition: { findMany },
    $transaction: vi.fn().mockImplementation((fn: (t: typeof tx) => unknown) => fn(tx)),
  } as unknown as PrismaService;
  return { prisma, queries, findMany };
}

/** Юнит-тесты BI-конструктора и drill-down модуля `tasks` (#1466). */
describe('TasksDashboardBuilder (#1466)', () => {
  it('buildTasksRbacSql учитывает TASK_VIEW_ALL, hiddenProjectIds, restrictedTypeIds, visibleTypeIds и scopeProjectIds', () => {
    const adminParts = buildTasksRbacSql(ADMIN_VIEWER, [T_VISIBLE], [P_VISIBLE]);
    const adminSql = adminParts.map((p) => p.sql).join(' ');
    const adminVals = adminParts.flatMap((p) => p.values);
    expect(adminSql).toContain('t.confidential = false');
    expect(adminSql).toContain('t."type_id" = ANY');
    expect(adminSql).toContain('t."project_id" = ANY');
    expect(JSON.stringify(adminVals)).toContain(P_HIDDEN);
    expect(JSON.stringify(adminVals)).toContain(T_RESTRICTED);
    expect(JSON.stringify(adminVals)).toContain(T_VISIBLE);
    expect(JSON.stringify(adminVals)).toContain(P_VISIBLE);

    // При пустом visibleTypeIds остаётся только прямое участие сотрудника, а при пустом scope — false.
    const regularParts = buildTasksRbacSql(REGULAR_VIEWER, [], []);
    const regularSql = regularParts.map((p) => p.sql).join(' ');
    expect(regularSql).not.toContain('t.confidential = false AND (t.project_id IS NULL');
    expect(regularSql).toContain('t."creator_id"');
    expect(regularSql).toContain('false');
  });

  it('buildTimeEntriesRbacSql защищает записи с task_id IS NULL через hiddenProjectIds и отсутствие TASK_VIEW_ALL', () => {
    const regTasksRbac = buildTasksRbacSql(REGULAR_VIEWER, null, null);
    const regTe = buildTimeEntriesRbacSql(REGULAR_VIEWER, regTasksRbac, [P_VISIBLE]);
    const regSql = regTe.map((p) => p.sql).join(' ');
    const regVals = regTe.flatMap((p) => p.values);
    expect(regSql).toContain('te."task_id" IS NULL');
    expect(regSql).toContain('NOT (te."project_id" = ANY');
    expect(regSql).toContain('te."user_id" = ANY');
    expect(JSON.stringify(regVals)).toContain(P_HIDDEN);
    expect(JSON.stringify(regVals)).toContain(REGULAR_VIEWER.id);

    const adminTasksRbac = buildTasksRbacSql(ADMIN_VIEWER, null, null);
    const adminTe = buildTimeEntriesRbacSql(ADMIN_VIEWER, adminTasksRbac, []);
    const adminSql = adminTe.map((p) => p.sql).join(' ');
    expect(adminSql).toContain('NOT (te."project_id" = ANY');
    expect(adminSql).not.toContain('te."user_id" = ANY');
    expect(adminSql).toContain('false');
  });

  it('executeTasksBuilder выполняет запросы для tasks (с cf) и time_entries (без fieldDefinition)', async () => {
    const { prisma, queries, findMany } = makePrismaSpy();
    const taskQuery: WidgetQueryBody = {
      kind: 'kpi',
      source: 'tasks',
      metric: 'tasks_overdue',
      period: '30d',
      builderQuery: {
        entity: 'tasks',
        measures: [{ fn: 'count' }],
        where: [],
        sortBy: 'value_desc',
        limit: 10,
      },
    };
    const taskRes = await executeTasksBuilder(prisma, taskQuery, ADMIN_VIEWER, [T_VISIBLE], null);
    expect(taskRes.status).toBe('ok');
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(queries[0]?.sql).toContain('FROM "tasks" t');

    queries.length = 0;
    findMany.mockClear();
    const teQuery: WidgetQueryBody = {
      kind: 'kpi',
      source: 'tasks',
      metric: 'tasks_overdue',
      period: '30d',
      builderQuery: {
        entity: 'time_entries',
        measures: [{ fn: 'sum', field: 'minutes' }],
        where: [],
        sortBy: 'value_desc',
        limit: 10,
      },
    };
    const teRes = await executeTasksBuilder(prisma, teQuery, REGULAR_VIEWER, null, null);
    expect(teRes.status).toBe('ok');
    expect(findMany).not.toHaveBeenCalled();
    expect(queries[0]?.sql).toContain('FROM');
    expect(queries[0]?.sql).toContain('"time_entries" te');
    expect(queries[0]?.sql).toContain('te."task_id" IS NULL');
  });

  it('executeTasksDrilldown пробрасывает все 4 измерения (taskStatus, taskPriority, userId, projectId)', async () => {
    const { prisma, queries } = makePrismaSpy([{ cnt: 1 }]);
    const baseQuery: WidgetQueryBody = {
      kind: 'kpi',
      source: 'tasks',
      metric: 'tasks_overdue',
      period: '30d',
    };
    const cases: Array<{
      dimension: DrilldownQueryBody['dimension'];
      bucketKey: string;
      expectedSql: string;
    }> = [
      { dimension: 'taskStatus', bucketKey: 'active', expectedSql: 't."system_state" =' },
      { dimension: 'taskPriority', bucketKey: 'urgent', expectedSql: 't."priority" =' },
      { dimension: 'userId', bucketKey: REGULAR_VIEWER.id, expectedSql: 't."assignee_id"::text =' },
      { dimension: 'projectId', bucketKey: P_VISIBLE, expectedSql: 't."project_id"::text =' },
    ];

    for (const c of cases) {
      queries.length = 0;
      await executeTasksDrilldown(
        prisma,
        { query: baseQuery, dimension: c.dimension, bucketKey: c.bucketKey, limit: 20 },
        REGULAR_VIEWER,
        null,
        null,
      );
      expect(queries[0]?.sql).toContain(c.expectedSql);
      expect(queries[0]?.values).toContain(c.bucketKey);
    }
  });

  it('executeTasksDrilldown поддерживает entity: time_entries через buildTimeEntriesSqlSpec (drilldownIdExpr = t.id) и buildTimeEntriesRbacSql (W3-29)', async () => {
    const { prisma, queries, findMany } = makePrismaSpy([
      { id: 'task-1', title: 'Задача', subtitle: 'Иван', _total: 1 },
    ]);
    const teQuery: WidgetQueryBody = {
      kind: 'chart',
      source: 'tasks',
      metric: 'labor_by_user',
      period: '30d',
      builderQuery: {
        entity: 'time_entries',
        groupBy: { field: 'userId' },
        measures: [{ fn: 'sum', field: 'minutes' }],
        where: [],
        sortBy: 'value_desc',
        limit: 10,
      },
    };

    const res = await executeTasksDrilldown(
      prisma,
      { query: teQuery, dimension: 'userId', bucketKey: REGULAR_VIEWER.id, limit: 20 },
      REGULAR_VIEWER,
      [T_VISIBLE],
      [P_VISIBLE],
    );

    expect(findMany).not.toHaveBeenCalled();
    expect(res.title).toBe('Трудозатраты');
    expect(res.items).toEqual([
      { id: 'task-1', entityKind: 'task', title: 'Задача', subtitle: 'Иван' },
    ]);
    expect(queries[0]?.sql).toContain('"time_entries" te');
    expect(queries[0]?.sql).toContain('te."task_id" IS NULL');
    expect(queries[0]?.sql).toContain('DISTINCT ON (t."id")');
  });

  it('describeTasksSchemas возвращает схемы tasks (с cf.*) и time_entries', async () => {
    const { prisma } = makePrismaSpy();
    const schemas = await describeTasksSchemas(prisma);
    expect(schemas.map((s) => s.entity)).toEqual(['tasks', 'time_entries']);
    const taskFields = schemas[0]?.fields.map((f) => f.key) ?? [];
    expect(taskFields).toContain(`cf.${CF_ID}`);
    expect(taskFields).toContain('spentHours');
    const teFields = schemas[1]?.fields.map((f) => f.key) ?? [];
    expect(teFields).toContain('minutes');
    expect(teFields).toContain('taskId');
    expect(teFields).toContain('status');
    expect(teFields).toContain('typeId');
    expect(teFields).toContain('comment');
  });

  it('buildTimeEntriesRbacSql изолирует чужие списания открытых проектов и поддерживает ГИП/personalOnly (#1843)', () => {
    const baseTasksRbac = buildTasksRbacSql(REGULAR_VIEWER, null, null);
    // Обычный сотрудник без подчинённых и без проектов руководства: открытый проект P_VISIBLE не открывает чужие часы.
    const memberSql = buildTimeEntriesRbacSql(
      { ...REGULAR_VIEWER, subordinateIds: [] },
      baseTasksRbac,
      null,
      [],
      false,
    )
      .map((s) => s.sql)
      .join(' AND ');
    expect(memberSql).toContain('te."user_id" = ANY(');
    expect(memberSql).not.toContain('COALESCE(te."project_id", t."project_id") = ANY(');

    // ГИП проекта P_VISIBLE видит списания участников своего проекта.
    const gipSql = buildTimeEntriesRbacSql(
      { ...REGULAR_VIEWER, subordinateIds: [] },
      baseTasksRbac,
      null,
      [P_VISIBLE],
      false,
    )
      .map((s) => s.sql)
      .join(' AND ');
    expect(gipSql).toContain('COALESCE(te."project_id", t."project_id") = ANY(');

    // Рамка personalOnly принудительно фильтрует строго по viewer.id.
    const personalSql = buildTimeEntriesRbacSql(
      { ...REGULAR_VIEWER, permissions: ['task.view_all'] },
      baseTasksRbac,
      null,
      [P_VISIBLE],
      true,
    )
      .map((s) => s.sql)
      .join(' AND ');
    expect(personalSql).toContain('te."user_id" =');
    expect(personalSql).toContain('::uuid');
  });
});
