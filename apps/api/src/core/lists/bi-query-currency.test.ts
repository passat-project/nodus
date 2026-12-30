import { describe, expect, it, vi } from 'vitest';

import { Prisma } from '../../generated/prisma/client.js';
import type { PrismaService } from '../database/prisma.service.js';
import {
  currencyAggColumnSql,
  currencyCodeSql,
  extractCurrencyIds,
  isMoneyAggregation,
  resolveBiCurrencySummary,
} from './bi-query-currency.js';
import { executeBiBuilderQuery } from './bi-query-executor.js';
import type { BiEntitySqlSpec } from './bi-query-sql.js';

const UUID_BYN = '11111111-1111-4111-8111-111111111111';
const UUID_USD = '22222222-2222-4222-8222-222222222222';
const CF_MONEY = '11111111-1111-4111-8111-111111111199';

function makeMoneySpec(): BiEntitySqlSpec {
  return {
    entity: 'tasks',
    label: 'Задачи',
    fromSql: Prisma.sql`"tasks" t`,
    idExpr: Prisma.sql`t."id"`,
    titleExpr: Prisma.sql`t."title"`,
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
    },
    cfColumn: Prisma.sql`t."custom_fields"`,
    cfDefs: new Map([[CF_MONEY, { id: CF_MONEY, name: 'Бюджет', type: 'money' }]]),
  };
}

function mockPrisma(rows: unknown[][]): PrismaService {
  let idx = 0;
  const tx = {
    $executeRawUnsafe: vi.fn().mockResolvedValue(0),
    $queryRaw: vi.fn(() => Promise.resolve(rows[idx++] ?? [])),
  };
  return { $transaction: vi.fn((fn: (t: typeof tx) => unknown) => fn(tx)) } as never;
}

/** Unit-тесты контроля и резолва валют в BI-виджетах (#2040). */
describe('bi-query-currency (#2040)', () => {
  it('isMoneyAggregation срабатывает только на числовых агрегациях с currencyExpr', () => {
    const expr = Prisma.sql`t."curr"`;
    expect(isMoneyAggregation('sum', expr)).toBe(true);
    expect(isMoneyAggregation('avg', expr)).toBe(true);
    expect(isMoneyAggregation('min', expr)).toBe(true);
    expect(isMoneyAggregation('max', expr)).toBe(true);
    expect(isMoneyAggregation('count', expr)).toBe(false);
    expect(isMoneyAggregation('filled', expr)).toBe(false);
    expect(isMoneyAggregation('share_pct', expr)).toBe(false);
    expect(isMoneyAggregation('sum', undefined)).toBe(false);
  });

  it('currencyCodeSql и currencyAggColumnSql формируют корректные SQL-фрагменты', () => {
    const expr = Prisma.sql`(t."custom_fields" -> 'f1' ->> 'currencyId')`;
    expect(currencyCodeSql(expr).sql).toContain('FROM "dictionary_items"');
    expect(currencyAggColumnSql(expr, '_currencies_0').sql).toContain('ARRAY_AGG(DISTINCT');
    expect(currencyAggColumnSql(expr, '_currencies_0').sql).toContain('"_currencies_0"');
  });

  it('extractCurrencyIds разбирает массивы и текстовые массивы PostgreSQL без пустых элементов', () => {
    expect(
      extractCurrencyIds([
        { _currencies_0: ['BYN', '  '], _currencies_1: null, other: ['IGNORED'] },
        { _currencies: '{"USD",NULL,"EUR"}' },
        { _currencies: 'RUB' },
      ]),
    ).toEqual(['BYN', 'USD', 'EUR', 'RUB']);
  });

  it('resolveBiCurrencySummary различает 0 валют, 1 строковый код, 1 UUID и смешение валют', async () => {
    const queryRaw = vi.fn().mockResolvedValue([{ code: 'BYN' }]);
    const tx = { $queryRaw: queryRaw } as never;

    expect(await resolveBiCurrencySummary(tx, [])).toEqual({});
    expect(await resolveBiCurrencySummary(tx, ['BYN', 'BYN'])).toEqual({ unit: 'BYN' });
    expect(queryRaw).not.toHaveBeenCalled();

    expect(await resolveBiCurrencySummary(tx, [UUID_BYN, UUID_USD])).toEqual({
      warning: 'mixed_currencies',
    });
    expect(queryRaw).not.toHaveBeenCalled();

    expect(await resolveBiCurrencySummary(tx, [UUID_BYN])).toEqual({ unit: 'BYN' });
    expect(queryRaw).toHaveBeenCalledTimes(1);

    queryRaw.mockResolvedValueOnce([]);
    expect(await resolveBiCurrencySummary(tx, [UUID_USD])).toEqual({});
  });

  it('KPI, Chart 1D/2D, Leaderboard и Pivot выставляют unit при 1 валюте и warning при смешении', async () => {
    const spec = makeMoneySpec();
    const moneySum = [{ fn: 'sum' as const, field: `cf.${CF_MONEY}` }];

    const rKpiOne = await executeBiBuilderQuery(
      mockPrisma([[{ val: 250, currencies: 1, single_curr: 'BYN' }]]),
      {
        kind: 'kpi',
        source: 'tasks',
        metric: 'tasks_total',
        period: 'all',
        builderQuery: {
          entity: 'tasks',
          measures: moneySum,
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

    const rChart1d = await executeBiBuilderQuery(
      mockPrisma([
        [
          { g_key: 'a', g_label: 'Проект А', m_0: 100, _currencies_0: ['BYN'] },
          { g_key: 'b', g_label: 'Проект Б', m_0: 200, _currencies_0: ['USD'] },
        ],
      ]),
      {
        kind: 'chart',
        source: 'tasks',
        metric: 'tasks_by_status',
        period: 'all',
        builderQuery: {
          entity: 'tasks',
          groupBy: { field: 'status' },
          measures: moneySum,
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

    const rLead = await executeBiBuilderQuery(
      mockPrisma([[{ g_key: 'a', g_label: 'Отдел', m_0: 300, _currencies_0: ['BYN', 'USD'] }]]),
      {
        kind: 'leaderboard',
        source: 'tasks',
        metric: 'labor_by_user',
        period: 'all',
        limit: 10,
        builderQuery: {
          entity: 'tasks',
          groupBy: { field: 'status' },
          measures: moneySum,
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

    const rChart2d = await executeBiBuilderQuery(
      mockPrisma([
        [{ g_key: 'a', g_label: 'А', s_label: 'Высокий', val: 50, cnt: 1, _currencies: ['USD'] }],
      ]),
      {
        kind: 'chart',
        source: 'tasks',
        metric: 'tasks_by_status',
        period: 'all',
        builderQuery: {
          entity: 'tasks',
          groupBy: { field: 'status' },
          seriesBy: { field: 'priority' },
          measures: moneySum,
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

    const rPivot = await executeBiBuilderQuery(
      mockPrisma([
        [
          { r_label: 'А', c_label: 'В работе', val: 100, cnt: 1, _currencies: ['BYN'] },
          { r_label: 'Б', c_label: 'В работе', val: 200, cnt: 1, _currencies: ['EUR'] },
        ],
      ]),
      {
        kind: 'pivot',
        period: 'all',
        builderQuery: {
          entity: 'tasks',
          groupBy: { field: 'status' },
          seriesBy: { field: 'priority' },
          measures: moneySum,
          where: [],
          sortBy: 'value_desc',
          limit: 20,
        },
      },
      spec,
      [],
      null,
    );
    expect(rPivot.data).toMatchObject({
      kind: 'pivot',
      warning: 'mixed_currencies',
      grandTotal: 0,
      rowTotals: [0, 0],
      colTotals: [0],
    });
  });

  it('мульти-мерный график не перезаписывает unit первой неденежной меры валютой второй меры и читает _all_currencies до LIMIT (#2040)', async () => {
    const spec: BiEntitySqlSpec = {
      ...makeMoneySpec(),
      columns: {
        ...makeMoneySpec().columns,
        spentHours: {
          key: 'spentHours',
          label: 'Время',
          type: 'duration',
          expr: Prisma.sql`t."spent_minutes"`,
          groupable: false,
          aggregatable: true,
          scaleDivisor: 60,
        },
      },
    };
    const rMulti = await executeBiBuilderQuery(
      mockPrisma([[{ g_key: 'a', g_label: 'А', m_0: 300, m_1: 1000, _all_currencies: ['BYN'] }]]),
      {
        kind: 'chart',
        source: 'tasks',
        metric: 'tasks_by_status',
        period: 'all',
        builderQuery: {
          entity: 'tasks',
          groupBy: { field: 'status' },
          measures: [
            { fn: 'sum', field: 'spentHours' },
            { fn: 'sum', field: `cf.${CF_MONEY}` },
          ],
          where: [],
          sortBy: 'value_desc',
          limit: 10,
        },
      },
      spec,
      [],
      null,
    );
    expect(rMulti.data).toMatchObject({
      kind: 'chart',
      series: [
        { key: 'm_0', valueFormat: 'duration_minutes', values: [300] },
        { key: 'm_1', values: [1000] },
      ],
    });
    expect((rMulti.data as { unit?: string }).unit).toBeUndefined();
    expect((rMulti.data as { warning?: string }).warning).toBeUndefined();

    // _all_currencies содержит валюту группы, отрезанной LIMIT → warning срабатывает.
    const rTruncated = await executeBiBuilderQuery(
      mockPrisma([[{ g_key: 'a', g_label: 'А', m_0: 10000, _all_currencies: ['BYN', 'USD'] }]]),
      {
        kind: 'leaderboard',
        source: 'tasks',
        metric: 'labor_by_user',
        period: 'all',
        limit: 1,
        builderQuery: {
          entity: 'tasks',
          groupBy: { field: 'status' },
          measures: [{ fn: 'sum', field: `cf.${CF_MONEY}` }],
          where: [],
          sortBy: 'value_desc',
          limit: 1,
        },
      },
      spec,
      [],
      null,
    );
    expect(rTruncated.data).toMatchObject({ kind: 'leaderboard', warning: 'mixed_currencies' });
    expect((rTruncated.data as { unit?: string }).unit).toBeUndefined();
  });
});
