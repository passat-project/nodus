import { describe, expect, it, vi } from 'vitest';
import type { BiBuilderQuery } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import type { PrismaService } from '../database/prisma.service.js';
import { buildBiCrossFilterClausesSql } from './bi-query-context-filters.js';
import { executeBiTable } from './bi-query-drilldown.js';
import { executeBiBuilderQuery } from './bi-query-executor.js';
import { buildMultiSumDivisorSql } from './bi-query-multi-split.js';
import { buildMeasureSql, type BiEntitySqlSpec } from './bi-query-sql.js';

const CF_PROJ_MULTI = '22222222-2222-4222-8222-222222222222';
const CF_PROJ_MULTI_2 = '22222222-2222-4222-8222-222222222223';
const CF_DURATION = '33333333-3333-4333-8333-333333333333';
const PROJ_OPEN = '44444444-4444-4444-8444-444444444444';
const PROJ_OPEN_2 = '44444444-4444-4444-8444-444444444445';
const PROJ_HIDDEN = '99999999-9999-4999-8999-999999999999';

/** Собирает спецификацию задач с множественными `cf.*(project)` и `duration`. */
function makeMultiSpec(
  hiddenProjectIds: readonly string[] = [PROJ_HIDDEN],
  withSecondProjectCf = false,
): BiEntitySqlSpec {
  const cfDefs = new Map([
    [
      CF_PROJ_MULTI,
      {
        id: CF_PROJ_MULTI,
        name: 'Проект переработки',
        type: 'project' as const,
        settings: { multiple: true },
      },
    ],
    [CF_DURATION, { id: CF_DURATION, name: 'Трудозатраты', type: 'duration' as const }],
  ]);
  if (withSecondProjectCf) {
    cfDefs.set(CF_PROJ_MULTI_2, {
      id: CF_PROJ_MULTI_2,
      name: 'Связанные проекты',
      type: 'project',
      settings: { multiple: true },
    });
  }
  return {
    entity: 'tasks',
    label: 'Задачи',
    fromSql: Prisma.sql`"tasks" t`,
    idExpr: Prisma.sql`t."id"`,
    titleExpr: Prisma.sql`t."title"`,
    dateExpr: Prisma.sql`t."created_at"`,
    drilldownEntityKind: 'task',
    columns: {
      projectId: {
        key: 'projectId',
        label: 'Проект',
        type: 'project',
        expr: Prisma.sql`t."project_id"`,
        groupable: true,
        aggregatable: false,
      },
    },
    cfColumn: Prisma.sql`t."custom_fields"`,
    cfDefs,
    hiddenProjectIds,
  };
}

/** Создаёт мок Prisma с перехватом SQL-запросов транзакции. */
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
  return { prisma, tx, capturedSql };
}

describe('BI-движок: множественные кастомные поля — деление SUM, таблицы и кросс-фильтры (#1897)', () => {
  it('делит SUM поровну через LATERAL .cnt в Chart 1D и Pivot без повторного SubPlan; AVG/MIN/MAX и COUNT не делятся', async () => {
    const spec = makeMultiSpec([]);

    const { prisma: pChart, capturedSql: sqlChart } = makePrismaMock([
      [{ g_key: PROJ_OPEN, g_label: 'Проект А', m_0: 12.5, m_1: 3 }],
    ]);
    await executeBiBuilderQuery(
      pChart,
      {
        kind: 'chart',
        source: 'tasks',
        metric: 'tasks_total',
        period: 'all',
        filters: { projectId: PROJ_OPEN },
        builderQuery: {
          entity: 'tasks',
          groupBy: { field: `cf.${CF_PROJ_MULTI}` },
          measures: [{ fn: 'sum', field: `cf.${CF_DURATION}` }, { fn: 'count' }],
          where: [],
          sortBy: 'value_desc',
          limit: 20,
        },
      },
      spec,
      [],
      null,
    );
    const chartSql = sqlChart[0]?.sql ?? '';
    expect(chartSql).toContain(
      'LEFT JOIN LATERAL (SELECT elem AS val, COUNT(*) OVER()::int AS cnt',
    );
    expect(chartSql).toContain('COALESCE("_ms_cf_22222222_2222_4222_8222_222222222222".cnt, 1)');
    // Нет двойного деления от groupBy + filters.projectId.
    expect(chartSql).not.toContain('GREATEST(jsonb_array_length(');
    expect(chartSql).toContain('COUNT(DISTINCT t."id")');

    // AVG / MIN / MAX не делятся даже при переданном sumDivisorSql.
    const div = Prisma.sql`COALESCE("_ms_cf".cnt, 1)`;
    for (const fn of ['avg', 'min', 'max'] as const) {
      expect(buildMeasureSql({ fn, field: `cf.${CF_DURATION}` }, spec, div).sql.sql).not.toContain(
        'COALESCE("_ms_cf".cnt, 1)',
      );
    }

    // Pivot использует LEFT JOIN LATERAL + .cnt.
    const { prisma: pPivot, capturedSql: sqlPivot } = makePrismaMock([
      [{ r_label: 'Проект А', c_label: 'Итого', val: 12.5, cnt: 3 }],
    ]);
    await executeBiBuilderQuery(
      pPivot,
      {
        kind: 'pivot',
        period: 'all',
        builderQuery: {
          entity: 'tasks',
          groupBy: { field: `cf.${CF_PROJ_MULTI}` },
          measures: [{ fn: 'sum', field: `cf.${CF_DURATION}` }],
          where: [],
          sortBy: 'value_desc',
          limit: 20,
        },
      },
      spec,
      [],
      null,
    );
    expect(sqlPivot[0]?.sql).toContain(
      'LEFT JOIN LATERAL (SELECT elem AS val, COUNT(*) OVER()::int AS cnt',
    );
    expect(sqlPivot[0]?.sql).toContain('.cnt, 1)');
  });

  it('buildMultiSumDivisorSql покрывает >=2 множественных cf.*(project) в одном CASE WHEN и ставит customFilters раньше projectId', () => {
    const spec = makeMultiSpec([], true);
    const baseBq: BiBuilderQuery = {
      entity: 'tasks',
      measures: [{ fn: 'sum', field: `cf.${CF_DURATION}` }],
      where: [],
      sortBy: 'value_desc',
      limit: 20,
    };

    // 1) При 2 множественных полях project обе ветки попадают в один CASE WHEN ... WHEN ... ELSE 1 END.
    const twoProjDiv = buildMultiSumDivisorSql(undefined, { projectId: PROJ_OPEN }, spec, baseBq);
    expect(twoProjDiv?.sql).toContain('CASE WHEN EXISTS');
    expect(twoProjDiv?.sql.match(/WHEN EXISTS/g)).toHaveLength(2);
    expect(twoProjDiv?.values).toContain(CF_PROJ_MULTI);
    expect(twoProjDiv?.values).toContain(CF_PROJ_MULTI_2);

    // 2) customFilters обрабатывается до projectId (безусловный GREATEST по CF_PROJ_MULTI, условный CASE только по CF_PROJ_MULTI_2).
    const comboDiv = buildMultiSumDivisorSql(
      undefined,
      { projectId: PROJ_OPEN, customFilters: { [`cf.${CF_PROJ_MULTI}`]: PROJ_OPEN_2 } },
      spec,
      baseBq,
    );
    expect(comboDiv?.sql).toContain('GREATEST(jsonb_array_length(');
    expect(comboDiv?.sql).toContain(' * (CASE WHEN EXISTS');
    expect(comboDiv?.sql.match(/WHEN EXISTS/g)).toHaveLength(1);

    // 3) customFilters с '__empty__' не добавляет делитель.
    const emptyDiv = buildMultiSumDivisorSql(
      undefined,
      { customFilters: { [`cf.${CF_PROJ_MULTI}`]: '__empty__' } },
      spec,
      baseBq,
    );
    expect(emptyDiv).toBeUndefined();
  });

  it('executeBiTable склеивает множественное cf.*(project) через string_agg с порядком и маскировкой скрытых проектов', async () => {
    const spec = makeMultiSpec([PROJ_HIDDEN]);
    const { tx, capturedSql } = makePrismaMock([
      [{ row_id: 't-1', _total: 1, c_0: 'Проект А, Скрытый проект' }],
    ]);

    const res = await executeBiTable(
      tx as never,
      {
        entity: 'tasks',
        measures: [{ fn: 'count' }],
        columns: [`cf.${CF_PROJ_MULTI}`],
        where: [],
        sortBy: 'value_desc',
        limit: 10,
      },
      spec,
      Prisma.sql`true`,
      10,
      '2026-12-01T00:00:00.000Z',
    );
    expect(res.status).toBe('ok');
    expect(res.data).toMatchObject({
      kind: 'table',
      rows: [{ id: 't-1', cells: { [`cf.${CF_PROJ_MULTI}`]: 'Проект А, Скрытый проект' } }],
    });
    const sql = capturedSql[0]?.sql ?? '';
    expect(sql).toContain('string_agg(');
    expect(sql).toContain('WITH ORDINALITY AS ms_elem(val, ord)');
    expect(sql).toContain('__hidden_project__');
    expect(sql.indexOf('FROM "projects"')).toBeLessThan(sql.indexOf('COUNT(*) OVER()'));
  });

  it('customFilters фильтрует множественное cf.*(project) по элементу, __empty__ и блокирует скрытый проект (I8)', () => {
    const spec = makeMultiSpec([PROJ_HIDDEN]);
    const baseBq: BiBuilderQuery = {
      entity: 'tasks',
      measures: [{ fn: 'count' }],
      where: [],
      sortBy: 'value_desc',
      limit: 20,
    };

    const byElem = buildBiCrossFilterClausesSql(
      { customFilters: { [`cf.${CF_PROJ_MULTI}`]: PROJ_OPEN } },
      spec,
      baseBq,
    );
    expect(byElem[0]!.sql).toContain('EXISTS (SELECT 1 FROM jsonb_array_elements_text(');

    const byEmpty = buildBiCrossFilterClausesSql(
      { customFilters: { [`cf.${CF_PROJ_MULTI}`]: '__empty__' } },
      spec,
      baseBq,
    );
    expect(byEmpty[0]!.sql).toContain('jsonb_array_length(');
    expect(byEmpty[0]!.sql).toContain('= 0');

    const byHidden = buildBiCrossFilterClausesSql(
      { customFilters: { [`cf.${CF_PROJ_MULTI}`]: PROJ_HIDDEN.toUpperCase() } },
      spec,
      baseBq,
    );
    expect(byHidden[0]!.sql).toBe('false');
  });
});
