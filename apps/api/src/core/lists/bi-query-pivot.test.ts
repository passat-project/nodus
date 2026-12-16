import { describe, expect, it, vi } from 'vitest';

import { Prisma } from '../../generated/prisma/client.js';
import type { PrismaService } from '../database/prisma.service.js';
import { executeBiBuilderQuery } from './bi-query-executor.js';
import { resolveBiField, type BiEntitySqlSpec } from './bi-query-sql.js';

const CF_ENUM = '55555555-5555-4555-8555-555555555555';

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
        label: 'Часы',
        type: 'number',
        expr: Prisma.sql`t."spent_hours"`,
        groupable: false,
        aggregatable: true,
      },
    },
    cfColumn: Prisma.sql`t."custom_fields"`,
    cfDefs: new Map([[CF_ENUM, { id: CF_ENUM, name: 'Категория', type: 'enum' }]]),
  };
}

function makePrismaMock(results: unknown[][]) {
  let idx = 0;
  const tx = {
    $executeRawUnsafe: vi.fn().mockResolvedValue(0),
    $queryRaw: vi.fn(() => Promise.resolve(results[idx++] ?? [])),
  };
  return {
    $transaction: vi.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
  } as unknown as PrismaService;
}

/** Тесты коллизий подписей в Pivot / 2D-чартах (`sum`, `avg`, `share_pct`) и сентинела `'__empty__'` в `enum` (#1616). */
describe('BI Pivot и 2D-коллизии подписей (#1616)', () => {
  it('маскирует сентинел __empty__ в enum labelForKeyExpr и аккумулирует коллизии по sum / avg / share_pct', async () => {
    const spec = makeSpec();
    const enumField = resolveBiField(`cf.${CF_ENUM}`, spec);
    expect(enumField.labelForKeyExpr!(Prisma.sql`agg.g_key`).sql).toContain(
      "= '__empty__' THEN NULL",
    );

    // Коллизия двух удалённых проектов в Pivot (sum: 3 + 4 = 7).
    const rPivot = await executeBiBuilderQuery(
      makePrismaMock([
        [
          { r_label: 'Иван', c_label: 'Удалённый проект', val: 3, cnt: 1 },
          { r_label: 'Иван', c_label: 'Удалённый проект', val: 4, cnt: 2 },
        ],
      ]),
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
      spec,
      [],
      null,
    );
    expect(rPivot.data).toMatchObject({ kind: 'pivot', cells: [[7]], grandTotal: 7 });

    // Коллизия в 2D-чарте (avg: (2*1 + 5*2) / 3 = 4).
    const rChart = await executeBiBuilderQuery(
      makePrismaMock([
        [
          { g_key: 'k1', g_label: 'Иван', s_label: 'Удалённый проект', val: 2, cnt: 1 },
          { g_key: 'k2', g_label: 'Иван', s_label: 'Удалённый проект', val: 5, cnt: 2 },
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
          seriesBy: { field: 'priority' },
          measures: [{ fn: 'avg', field: 'spentHours' }],
          where: [],
          sortBy: 'value_desc',
          limit: 20,
        },
      },
      spec,
      [],
      null,
    );
    expect(rChart.data).toMatchObject({
      kind: 'chart',
      series: [{ key: 'Удалённый проект', values: [4] }],
    });

    // Коллизия с share_pct: взвешенное среднее ((100*1 + 50*3) / 4 = 62.5), не 150%.
    const rShare = await executeBiBuilderQuery(
      makePrismaMock([
        [
          { r_label: 'Иван', c_label: 'Удалённый проект', val: 100, cnt: 1 },
          { r_label: 'Иван', c_label: 'Удалённый проект', val: 50, cnt: 3 },
        ],
      ]),
      {
        kind: 'pivot',
        period: 'all',
        builderQuery: {
          entity: 'tasks',
          groupBy: { field: 'status' },
          seriesBy: { field: 'priority' },
          measures: [{ fn: 'share_pct', field: 'status' }],
          where: [],
          sortBy: 'value_desc',
          limit: 20,
        },
      },
      spec,
      [],
      null,
    );
    expect(rShare.data).toMatchObject({ kind: 'pivot', cells: [[62.5]] });
  });
});
