import { describe, expect, it, vi } from 'vitest';
import { type BiBuilderQuery, type WidgetQueryBody } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import type { PrismaService } from '../database/prisma.service.js';
import { executeBiBuilderQuery } from './bi-query-executor.js';
import {
  buildBiFilterClausesSql,
  buildMeasureSql,
  resolveBiField,
  type BiEntitySqlSpec,
} from './bi-query-sql.js';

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
    });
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
      [{ cnt: 1 }],
      [{ row_id: 't-1', c_0: 'open', c_1: 'high' }],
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

  it('аккумулирует коллизии одинаковых подписей в Pivot и 2D-чарте и маскирует __empty__ в enum (#1616)', async () => {
    const cfEnumId = '55555555-5555-4555-8555-555555555555';
    const specWithEnum: BiEntitySqlSpec = {
      ...makeSpec(),
      cfColumn: Prisma.sql`t."custom_fields"`,
      cfDefs: new Map([[cfEnumId, { id: cfEnumId, name: 'Категория', type: 'enum' }]]),
    };
    const enumField = resolveBiField(`cf.${cfEnumId}`, specWithEnum);
    const labelSql = enumField.labelForKeyExpr!(Prisma.sql`agg.g_key`).sql;
    expect(labelSql).toContain("= '__empty__' THEN NULL");

    // Коллизия двух удалённых проектов в Pivot: значения суммируются (3 + 4 = 7), не перезаписываются.
    const { prisma: pPivot } = makePrismaMock([
      [
        { r_label: 'Иван', c_label: 'Удалённый проект', val: 3, cnt: 1 },
        { r_label: 'Иван', c_label: 'Удалённый проект', val: 4, cnt: 2 },
      ],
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
          measures: [{ fn: 'sum', field: 'spentHours' }],
          where: [],
          sortBy: 'value_desc',
          limit: 20,
        },
      },
      specWithEnum,
      [],
      null,
    );
    expect(rPivot.data).toMatchObject({ kind: 'pivot', cells: [[7]], grandTotal: 7 });

    // Коллизия в 2D-чарте с avg (взвешенное среднее: (2*1 + 5*2) / 3 = 4).
    const { prisma: pChart } = makePrismaMock([
      [
        { g_key: 'k1', g_label: 'Иван', s_label: 'Удалённый проект', val: 2, cnt: 1 },
        { g_key: 'k2', g_label: 'Иван', s_label: 'Удалённый проект', val: 5, cnt: 2 },
      ],
    ]);
    const rChart = await executeBiBuilderQuery(
      pChart,
      {
        kind: 'chart',
        source: 'tasks',
        metric: 'tasks_by_status',
        period: 'all',
        builderQuery: {
          entity: 'tasks',
          groupBy: { field: 'status' },
          seriesBy: { field: 'priority' },
          measures: [{ fn: 'avg', field: 'spentHours' }],
          where: [],
          sortBy: 'value_desc',
          limit: 20,
        },
      },
      specWithEnum,
      [],
      null,
    );
    expect(rChart.data).toMatchObject({
      kind: 'chart',
      series: [{ key: 'Удалённый проект', values: [4] }],
    });
  });
});
