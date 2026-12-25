import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import type { PrismaService } from '../database/prisma.service.js';
import { executeBiTable } from './bi-query-drilldown.js';
import { executeBiDrilldown, joinWhereSql } from './bi-query-executor.js';
import {
  buildBiEntitySchema,
  isPgTimeoutError,
  resolveBiField,
  runWithBiTimeout,
  type BiEntitySqlSpec,
} from './bi-query-sql.js';

const CF_MULTI = '22222222-2222-4222-8222-222222222222';
const IND_NUM = '33333333-3333-4333-8333-333333333333';
const ANC_KIND = '44444444-4444-4444-8444-444444444444';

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
    },
    cfColumn: Prisma.sql`t."custom_fields"`,
    cfDefs: new Map([
      [CF_MULTI, { id: CF_MULTI, name: 'Теги', type: 'enum', settings: { multiple: true } }],
    ]),
    indicatorColumn: Prisma.sql`t."indicator_values"`,
    indicatorDefs: new Map([[IND_NUM, { id: IND_NUM, name: 'Листов', kind: 'number' }]]),
    ancestorColumn: Prisma.sql`anc."ancestor_map"`,
    ancestorDefs: new Map([[ANC_KIND, { kindId: ANC_KIND, name: 'Объект' }]]),
  };
}

describe('BI SQL-движок: drilldown, prototype guard и таймауты (#1466)', () => {
  it('защищается от prototype-ключей (`toString`/`constructor`) и читает `ind.*` / `ancestor.*`', () => {
    const spec = makeSpec();
    expect(() => resolveBiField('toString', spec)).toThrow();
    expect(() => resolveBiField('constructor', spec)).toThrow();

    const ind = resolveBiField(`ind.${IND_NUM}`, spec);
    expect(ind.expr.sql).toContain("-> 'v'");
    expect(ind.numericExpr).not.toBeNull();

    const anc = resolveBiField(`ancestor.${ANC_KIND}`, spec);
    expect(anc.expr.sql).toContain("->> 'name'");

    const schema = buildBiEntitySchema(spec);
    expect(schema.fields.some((f) => f.key === `ind.${IND_NUM}`)).toBe(true);
    expect(schema.fields.some((f) => f.key === `ancestor.${ANC_KIND}`)).toBe(true);
  });

  it('joinWhereSql оборачивает каждый предикат в скобки, исключая перехват приоритета OR', () => {
    const sql = joinWhereSql([Prisma.sql`a = 1 OR b = 2`, Prisma.sql`c = 3`]);
    expect(sql.sql).toBe('(a = 1 OR b = 2) AND (c = 3)');
    expect(joinWhereSql([]).sql).toBe('true');
  });

  it('runWithBiTimeout передаёт `{ timeout: 7000 }` в `$transaction` и маппит PG 57014 → 504', async () => {
    const prisma = {
      $transaction: vi.fn().mockRejectedValue({ code: '57014', message: 'statement timeout' }),
    } as unknown as PrismaService;
    expect(isPgTimeoutError({ code: '57014' })).toBe(true);
    await expect(runWithBiTimeout(prisma, async () => 1)).rejects.toMatchObject({
      code: ErrorCode.REPORT_QUERY_TIMEOUT,
      httpStatus: 504,
    });
    expect((prisma.$transaction as ReturnType<typeof vi.fn>).mock.calls[0]?.[1]).toEqual({
      timeout: 7000,
    });
  });

  it('executeBiDrilldown использует единый подзапрос `DISTINCT ON (id)` с `COUNT(*) OVER()` и `LEFT JOIN LATERAL` для `multienum`', async () => {
    const capturedSql: Prisma.Sql[] = [];
    const tx = {
      $executeRawUnsafe: vi.fn().mockResolvedValue(0),
      $queryRaw: vi.fn((first: TemplateStringsArray | Prisma.Sql, ...rest: unknown[]) => {
        const built = Array.isArray(first)
          ? Prisma.sql(first as TemplateStringsArray, ...rest)
          : (first as Prisma.Sql);
        capturedSql.push(built);
        return Promise.resolve([{ id: 't-1', title: 'Задача 1', subtitle: 'high', _total: 2 }]);
      }),
    };
    const prisma = {
      $transaction: vi.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    } as unknown as PrismaService;

    const res = await executeBiDrilldown(
      prisma,
      {
        query: {
          kind: 'chart',
          source: 'tasks',
          metric: 'tasks_by_status',
          period: 'all',
          builderQuery: {
            entity: 'tasks',
            groupBy: { field: `cf.${CF_MULTI}` },
            measures: [{ fn: 'count' }],
            where: [],
            sortBy: 'value_desc',
            limit: 20,
          },
        },
        bucketKey: 'Срочно',
        limit: 20,
      },
      makeSpec(),
      [Prisma.sql`t."deleted_at" IS NULL`],
      null,
    );
    expect(res.total).toBe(2);
    expect(capturedSql).toHaveLength(1);
    const dataSql = capturedSql[0]?.sql ?? '';
    expect(dataSql).toContain('COUNT(*) OVER()::int AS "_total"');
    expect(dataSql).toContain(
      'LEFT JOIN LATERAL (SELECT elem AS val, COUNT(*) OVER()::int AS cnt FROM jsonb_array_elements_text(',
    );
    expect(dataSql).toContain('SELECT DISTINCT ON (');
    expect(dataSql).toContain('ORDER BY sub.ord DESC NULLS LAST');
  });

  it('executeBiDrilldown использует InitPlan вместо SubPlan для текстовых подписей и сентинелов cf.*(project|enum) (#1616)', async () => {
    const cfProj = '66666666-6666-4666-8666-666666666666';
    const cfEnum = '77777777-7777-4777-8777-777777777777';
    const spec: BiEntitySqlSpec = {
      ...makeSpec(),
      hiddenProjectIds: [],
      cfDefs: new Map([
        [cfProj, { id: cfProj, name: 'Проект', type: 'project' }],
        [cfEnum, { id: cfEnum, name: 'Категория', type: 'enum' }],
      ]),
    };
    const capturedSql: Prisma.Sql[] = [];
    const tx = {
      $executeRawUnsafe: vi.fn().mockResolvedValue(0),
      $queryRaw: vi.fn((first: TemplateStringsArray | Prisma.Sql, ...rest: unknown[]) => {
        const built = Array.isArray(first)
          ? Prisma.sql(first as TemplateStringsArray, ...rest)
          : (first as Prisma.Sql);
        capturedSql.push(built);
        return Promise.resolve([{ cnt: 0 }]);
      }),
    };
    const prisma = {
      $transaction: vi.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    } as unknown as PrismaService;

    await executeBiDrilldown(
      prisma,
      {
        query: {
          kind: 'pivot',
          period: 'all',
          builderQuery: {
            entity: 'tasks',
            groupBy: { field: `cf.${cfProj}` },
            seriesBy: { field: `cf.${cfEnum}` },
            measures: [{ fn: 'count' }],
            where: [],
            sortBy: 'value_desc',
            limit: 20,
          },
        },
        bucketKey: 'Объект А',
        seriesKey: 'Срочно',
        limit: 20,
      },
      spec,
      [],
      null,
    );
    const countSql = capturedSql[0]?.sql ?? '';
    expect(countSql).toContain('IN (SELECT p."id"::text FROM "projects" p WHERE p."name" =');
    expect(countSql).toContain(
      'IN (SELECT di."id"::text FROM "dictionary_items" di WHERE di."name" =',
    );
    expect(countSql).not.toContain('COALESCE((SELECT p."name"');
  });

  it('executeBiTable отдаёт drilldownIdExpr как row_id с единым `COUNT(*) OVER()` и ORDER BY по idExpr (W9-11)', async () => {
    const spec: BiEntitySqlSpec = {
      ...makeSpec(),
      drilldownIdExpr: Prisma.sql`t."assignee_id"`,
      drilldownEntityKind: 'user',
    };
    const capturedSql: Prisma.Sql[] = [];
    const tx = {
      $queryRaw: vi.fn((first: TemplateStringsArray | Prisma.Sql, ...rest: unknown[]) => {
        const built = Array.isArray(first)
          ? Prisma.sql(first as TemplateStringsArray, ...rest)
          : (first as Prisma.Sql);
        capturedSql.push(built);
        return Promise.resolve([
          { row_id: 'u-1', _total: 2, c_0: 'in_progress' },
          { row_id: 'u-1', _total: 2, c_0: 'done' },
        ]);
      }),
    };

    const res = await executeBiTable(
      tx as never,
      {
        entity: 'tasks',
        measures: [{ fn: 'count' }],
        columns: ['status'],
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
      total: 2,
      rows: [
        { id: 'u-1', entityKind: 'user', cells: { status: 'in_progress' } },
        { id: 'u-1', entityKind: 'user', cells: { status: 'done' } },
      ],
    });
    expect(capturedSql).toHaveLength(1);
    expect(capturedSql[0]?.sql).toContain('COUNT(*) OVER()::int AS "_total"');
    expect(capturedSql[0]?.sql).toContain('(t."assignee_id")::text AS row_id');
    expect(capturedSql[0]?.sql).toContain(', t."id" ASC');
  });

  it('executeBiTable откладывает скалярные подзапросы labelForKeyExpr во внешний SELECT после LIMIT', async () => {
    const cfEnum = '77777777-7777-4777-8777-777777777777';
    const spec: BiEntitySqlSpec = {
      ...makeSpec(),
      cfDefs: new Map([[cfEnum, { id: cfEnum, name: 'Категория', type: 'enum' }]]),
    };
    const capturedSql: Prisma.Sql[] = [];
    const tx = {
      $queryRaw: vi.fn((first: TemplateStringsArray | Prisma.Sql, ...rest: unknown[]) => {
        const built = Array.isArray(first)
          ? Prisma.sql(first as TemplateStringsArray, ...rest)
          : (first as Prisma.Sql);
        capturedSql.push(built);
        return Promise.resolve([{ row_id: 't-1', _total: 5, c_0: 'Срочно', c_1: 'open' }]);
      }),
    };

    const res = await executeBiTable(
      tx as never,
      {
        entity: 'tasks',
        measures: [{ fn: 'count' }],
        columns: [`cf.${cfEnum}`, 'status'],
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
    expect(res.data).toMatchObject({ kind: 'table', total: 5 });
    const sql = capturedSql[0]?.sql ?? '';
    // Подзапрос dictionary_items вынесен во внешний SELECT, а не внутрь WindowAgg под FROM (...) sub.
    expect(sql.indexOf('FROM "dictionary_items"')).toBeLessThan(sql.indexOf('COUNT(*) OVER()'));
  });
});
