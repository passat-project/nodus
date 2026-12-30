import { describe, expect, it, vi } from 'vitest';
import { type BiBuilderQuery, type WidgetQueryBody } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import type { PrismaService } from '../database/prisma.service.js';
import { executeBiBuilderQuery } from './bi-query-executor.js';
import { buildBiFilterClausesSql, buildMeasureSql, type BiEntitySqlSpec } from './bi-query-sql.js';

const CF_MONEY = '11111111-1111-4111-8111-111111111111';

function makeSpec(): BiEntitySqlSpec {
  return {
    entity: 'tasks',
    label: 'Задачи',
    fromSql: Prisma.sql`"tasks" t`,
    idExpr: Prisma.sql`t."id"`,
    titleExpr: Prisma.sql`t."title"`,
    subtitleExpr: Prisma.sql`t."priority"`,
    dateExpr: Prisma.sql`t."created_at"`,
    drilldownEntityKind: 'task',
    columns: {
      status: {
        key: 'status',
        label: 'Статус',
        type: 'enum',
        expr: Prisma.sql`t."system_state"`,
        groupable: true,
        aggregatable: false,
      },
      priority: {
        key: 'priority',
        label: 'Приоритет',
        type: 'enum',
        expr: Prisma.sql`t."priority"`,
        groupable: true,
        aggregatable: false,
      },
      spentHours: {
        key: 'spentHours',
        label: 'Факт (ч)',
        type: 'number',
        expr: Prisma.sql`t."spent_minutes"`,
        groupable: false,
        aggregatable: true,
        scaleDivisor: 60,
      },
      createdAt: {
        key: 'createdAt',
        label: 'Создано',
        type: 'date',
        expr: Prisma.sql`t."created_at"`,
        groupable: true,
        aggregatable: false,
      },
    },
    cfColumn: Prisma.sql`t."custom_fields"`,
    cfDefs: new Map([[CF_MONEY, { id: CF_MONEY, name: 'Бюджет', type: 'money' }]]),
  };
}

function makePrismaMock(queryResults: unknown[][]) {
  let idx = 0;
  const capturedSql: Prisma.Sql[] = [];
  const tx = {
    $executeRawUnsafe: vi.fn().mockResolvedValue(0),
    $queryRaw: vi.fn((first: TemplateStringsArray | Prisma.Sql, ...rest: unknown[]) => {
      const built = Array.isArray(first)
        ? Prisma.sql(first as TemplateStringsArray, ...rest)
        : (first as Prisma.Sql);
      capturedSql.push(built);
      return Promise.resolve(queryResults[idx++] ?? []);
    }),
  };
  const prisma = {
    $transaction: vi.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
  } as unknown as PrismaService;
  return { prisma, capturedSql };
}

describe('BI SQL-движок: KPI, Chart 1D/2D, Pivot и Table (#1466)', () => {
  it('KPI с денежным полем и разными валютами выставляет подсказку о смешении валют', async () => {
    const { prisma } = makePrismaMock([[{ val: 1500.456, currencies: 2 }]]);
    const bq: BiBuilderQuery = {
      entity: 'tasks',
      measures: [{ fn: 'sum', field: `cf.${CF_MONEY}` }],
      where: [],
      sortBy: 'value_desc',
      limit: 20,
    };
    const res = await executeBiBuilderQuery(
      prisma,
      { kind: 'kpi', source: 'tasks', metric: 'tasks_total', period: '30d', builderQuery: bq },
      makeSpec(),
      [Prisma.sql`t."deleted_at" IS NULL`],
      null,
    );
    expect(res.status).toBe('ok');
    expect(res.data).toMatchObject({
      kind: 'kpi',
      value: 1500.46,
      hint: 'Обнаружены разные валюты',
      warning: 'mixed_currencies',
    });
  });

  it('KPI, Chart 1D/2D, Leaderboard и Pivot с money выставляют unit при 1 валюте и warning при смешении (#2040)', async () => {
    const spec = makeSpec();

    // KPI с одной валютой → unit = 'BYN' без warning.
    const { prisma: pKpiOne } = makePrismaMock([[{ val: 250, currencies: 1, single_curr: 'BYN' }]]);
    const rKpiOne = await executeBiBuilderQuery(
      pKpiOne,
      {
        kind: 'kpi',
        source: 'tasks',
        metric: 'tasks_total',
        period: 'all',
        builderQuery: {
          entity: 'tasks',
          measures: [{ fn: 'sum', field: `cf.${CF_MONEY}` }],
          where: [],
          sortBy: 'value_desc',
          limit: 20,
        },
      },
      spec,
      [],
      null,
    );
    expect(rKpiOne.data).toMatchObject({ kind: 'kpi', value: 250, unit: 'BYN' });
    expect((rKpiOne.data as { warning?: string }).warning).toBeUndefined();

    // Chart 1D со смешанными валютами в разных бакетах → warning: 'mixed_currencies', unit не ставится.
    const { prisma: pChart1d } = makePrismaMock([
      [
        { g_key: 'a', g_label: 'Проект А', m_0: 100, _currencies_0: ['BYN'] },
        { g_key: 'b', g_label: 'Проект Б', m_0: 200, _currencies_0: ['USD'] },
      ],
    ]);
    const rChart1d = await executeBiBuilderQuery(
      pChart1d,
      {
        kind: 'chart',
        source: 'tasks',
        metric: 'tasks_by_status',
        period: 'all',
        builderQuery: {
          entity: 'tasks',
          groupBy: { field: 'status' },
          measures: [{ fn: 'sum', field: `cf.${CF_MONEY}` }],
          where: [],
          sortBy: 'value_desc',
          limit: 20,
        },
      },
      spec,
      [],
      null,
    );
    expect(rChart1d.data).toMatchObject({ kind: 'chart', warning: 'mixed_currencies' });
    expect((rChart1d.data as { unit?: string }).unit).toBeUndefined();

    // Leaderboard со смешанными валютами → warning: 'mixed_currencies'.
    const { prisma: pLead } = makePrismaMock([
      [{ g_key: 'a', g_label: 'Отдел', m_0: 300, _currencies_0: ['BYN', 'USD'] }],
    ]);
    const rLead = await executeBiBuilderQuery(
      pLead,
      {
        kind: 'leaderboard',
        source: 'tasks',
        metric: 'tasks_by_assignee',
        period: 'all',
        builderQuery: {
          entity: 'tasks',
          groupBy: { field: 'status' },
          measures: [{ fn: 'sum', field: `cf.${CF_MONEY}` }],
          where: [],
          sortBy: 'value_desc',
          limit: 20,
        },
      },
      spec,
      [],
      null,
    );
    expect(rLead.data).toMatchObject({ kind: 'leaderboard', warning: 'mixed_currencies' });

    // Chart 2D с одной валютой → unit: 'USD', без warning.
    const { prisma: pChart2d } = makePrismaMock([
      [{ g_key: 'a', g_label: 'А', s_label: 'Высокий', val: 50, cnt: 1, _currencies: ['USD'] }],
    ]);
    const rChart2d = await executeBiBuilderQuery(
      pChart2d,
      {
        kind: 'chart',
        source: 'tasks',
        metric: 'tasks_by_status',
        period: 'all',
        builderQuery: {
          entity: 'tasks',
          groupBy: { field: 'status' },
          seriesBy: { field: 'priority' },
          measures: [{ fn: 'sum', field: `cf.${CF_MONEY}` }],
          where: [],
          sortBy: 'value_desc',
          limit: 20,
        },
      },
      spec,
      [],
      null,
    );
    expect(rChart2d.data).toMatchObject({ kind: 'chart', unit: 'USD' });

    // Pivot со смешанными валютами → warning: 'mixed_currencies'.
    const { prisma: pPivotMixed } = makePrismaMock([
      [
        { r_label: 'А', c_label: 'В работе', val: 100, cnt: 1, _currencies: ['BYN'] },
        { r_label: 'Б', c_label: 'В работе', val: 200, cnt: 1, _currencies: ['EUR'] },
      ],
    ]);
    const rPivotMixed = await executeBiBuilderQuery(
      pPivotMixed,
      {
        kind: 'pivot',
        period: 'all',
        builderQuery: {
          entity: 'tasks',
          groupBy: { field: 'status' },
          seriesBy: { field: 'priority' },
          measures: [{ fn: 'sum', field: `cf.${CF_MONEY}` }],
          where: [],
          sortBy: 'value_desc',
          limit: 20,
        },
      },
      spec,
      [],
      null,
    );
    expect(rPivotMixed.data).toMatchObject({ kind: 'pivot', warning: 'mixed_currencies' });
  });

  it('Chart 1D с dateBucket сортирует `label_asc` по колонке `1` (`g_key`), а 2D уважает `sortBy`', async () => {
    const { prisma: p1, capturedSql: sql1 } = makePrismaMock([
      [
        { g_key: '2026-01-01', g_label: '01.2026', m_0: 3, m_1: 12 },
        { g_key: '2026-02-01', g_label: '02.2026', m_0: 5, m_1: 20 },
      ],
    ]);
    const q1: WidgetQueryBody = {
      kind: 'chart',
      source: 'tasks',
      metric: 'tasks_by_status',
      period: 'all',
      builderQuery: {
        entity: 'tasks',
        groupBy: { field: 'createdAt', dateBucket: 'month' },
        measures: [{ fn: 'count' }, { fn: 'sum', field: 'spentHours', label: 'Часы' }],
        where: [],
        sortBy: 'label_asc',
        limit: 20,
      },
    };
    const r1 = await executeBiBuilderQuery(p1, q1, makeSpec(), [], null);
    expect(r1.status).toBe('ok');
    expect(sql1[0]?.sql).toContain('ORDER BY 1 ASC');
    expect(r1.data).toMatchObject({ kind: 'chart', categories: ['01.2026', '02.2026'] });

    const { prisma: p2 } = makePrismaMock([
      [
        { g_key: 'b', g_label: 'Бета', s_label: 'Высокий', val: 10 },
        { g_key: 'a', g_label: 'Альфа', s_label: 'Низкий', val: 2 },
      ],
    ]);
    const q2: WidgetQueryBody = {
      kind: 'chart',
      source: 'tasks',
      metric: 'tasks_by_status',
      period: 'all',
      builderQuery: {
        entity: 'tasks',
        groupBy: { field: 'status' },
        seriesBy: { field: 'priority' },
        measures: [{ fn: 'count' }],
        where: [],
        sortBy: 'value_asc',
        limit: 20,
      },
    };
    const r2 = await executeBiBuilderQuery(p2, q2, makeSpec(), [], null);
    expect(r2.data).toMatchObject({ kind: 'chart', categories: ['Альфа', 'Бета'] });
  });

  it('Pivot, Table, фильтры и меры filled/share_pct возвращают ожидаемые результаты', async () => {
    const { prisma: pPivot } = makePrismaMock([
      [{ r_label: 'В работе', c_label: 'Высокий', val: 4 }],
    ]);
    const rPivot = await executeBiBuilderQuery(
      pPivot,
      {
        kind: 'pivot',
        period: 'all',
        builderQuery: {
          entity: 'tasks',
          groupBy: { field: 'status' },
          seriesBy: { field: 'priority' },
          measures: [{ fn: 'count' }],
          where: [],
          sortBy: 'value_desc',
          limit: 20,
        },
      },
      makeSpec(),
      [],
      null,
    );
    expect(rPivot.data).toMatchObject({ kind: 'pivot', grandTotal: 4 });

    const { prisma: pTable } = makePrismaMock([
      [{ row_id: 't-1', _total: 1, c_0: 'open', c_1: 'high' }],
    ]);
    const rTable = await executeBiBuilderQuery(
      pTable,
      {
        kind: 'table',
        period: 'all',
        limit: 10,
        builderQuery: {
          entity: 'tasks',
          measures: [{ fn: 'count' }],
          columns: ['status', 'priority', 'deleted_col'],
          where: [{ kind: 'field', field: 'status' as never, op: 'eq', value: 'open' }],
          sortBy: 'value_desc',
          limit: 10,
        },
      },
      makeSpec(),
      [],
      null,
    );
    expect(rTable.data).toMatchObject({ kind: 'table', total: 1 });

    const clauses = buildBiFilterClausesSql(
      [
        { kind: 'field', field: 'status' as never, op: 'filled' },
        { kind: 'field', field: 'status' as never, op: 'not_filled' },
        { kind: 'field', field: 'status' as never, op: 'ne', value: 'closed' },
        { kind: 'field', field: 'status' as never, op: 'in_any', value: ['open'] },
        { kind: 'field', field: 'status' as never, op: 'contains', value: 'op' },
        { kind: 'field', field: 'status' as never, op: 'not_contains', value: 'cl' },
        { kind: 'field', field: 'spentHours' as never, op: 'gte', value: 2 },
      ],
      makeSpec(),
    );
    expect(clauses).toHaveLength(7);
    expect(buildMeasureSql({ fn: 'filled', field: 'status' }, makeSpec()).sql.sql).toContain(
      'COUNT',
    );
    expect(buildMeasureSql({ fn: 'share_pct', field: 'status' }, makeSpec()).sql.sql).toContain(
      '100.0',
    );
  });
});
