import { describe, expect, it } from 'vitest';
import { ErrorCode, type FilterGroup } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { DomainException } from '../errors/domain-exception.js';
import type { ResolvedActorResult } from '../ports/filter-actor-resolver.port.js';
import { filterTreeSql, type FilterSqlSpec } from './filter-tree-sql.js';
import type { ListIndicatorDef } from './list-ext-sql.js';

const U1 = '00000000-0000-4000-8000-000000000101';
const DEPT_1 = '00000000-0000-4000-8000-000000000201';
const KIND_1 = '00000000-0000-4000-8000-000000000301';
const IND_NUM = '00000000-0000-4000-8000-000000000401';
const IND_MONEY = '00000000-0000-4000-8000-000000000402';
const IND_DT = '00000000-0000-4000-8000-000000000403';
const IND_BOOL = '00000000-0000-4000-8000-000000000404';
const IND_TXT = '00000000-0000-4000-8000-000000000405';
const CUR_BYN = '00000000-0000-4000-8000-000000000501';

/** Описания показателей папки для тестов indicatorRuleSql. */
const indicatorDefs = new Map<string, ListIndicatorDef>([
  [IND_NUM, { id: IND_NUM, valueKind: 'numeric' }],
  [IND_MONEY, { id: IND_MONEY, valueKind: 'money' }],
  [IND_DT, { id: IND_DT, valueKind: 'datetime' }],
  [IND_BOOL, { id: IND_BOOL, valueKind: 'text' }],
  [IND_TXT, { id: IND_TXT, valueKind: 'text' }],
]);

/** Единая SQL-спецификация системных полей, предков и показателей. */
const spec: FilterSqlSpec = {
  ancestorColumn: Prisma.sql`t.ancestor_map`,
  ancestorKindIds: new Set([KIND_1]),
  indicatorColumn: Prisma.sql`n.indicator_values`,
  indicatorDefs,
  fields: {
    dOnly: { kind: 'date', expr: Prisma.sql`t.due_date` },
    ts: { kind: 'timestamptz', expr: Prisma.sql`t.created_at` },
    num: { kind: 'numeric', expr: Prisma.sql`t.number` },
    uid: { kind: 'uuid', expr: Prisma.sql`t.id` },
    txt: { kind: 'text', expr: Prisma.sql`t.title` },
    flag: { kind: 'boolean', expr: Prisma.sql`t.is_active` },
    dept: { kind: 'department', expr: Prisma.sql`t.dept_id` },
  },
};

const resolved: ResolvedActorResult = {
  userIdsByToken: new Map([['me', [U1]]]),
  deptIdsByToken: new Map([[`dept:${DEPT_1}:0`, [DEPT_1]]]),
};
const now = new Date('2026-12-15T09:00:00.000Z');
const run = (items: FilterGroup['items'], tolerate = false) =>
  filterTreeSql({ kind: 'group', logic: 'and', items }, spec, resolved, now, {
    tolerateUnknownCustomFields: tolerate,
  });

describe('filter-tree-system-fields + filterTreeSql (#1319)', () => {
  it('строит SQL для системных полей date и timestamptz (relative, between, eq/ne, gt..lte)', () => {
    const sql = run([
      { kind: 'rule', field: 'dOnly', op: 'date_relative', value: { preset: 'today' } },
      {
        kind: 'rule',
        field: 'dOnly',
        op: 'between',
        value: { from: '2026-12-01', to: '2026-12-31' },
      },
      { kind: 'rule', field: 'dOnly', op: 'eq', value: '2026-12-15' },
      { kind: 'rule', field: 'dOnly', op: 'gt', value: '2026-12-01' },
      {
        kind: 'rule',
        field: 'ts',
        op: 'between',
        value: { from: '2026-12-01', to: '2026-12-02T10:00:00.000Z' },
      },
      {
        kind: 'rule',
        field: 'ts',
        op: 'between',
        value: { from: '2026-12-01T00:00:00.000Z', to: '2026-12-10' },
      },
      { kind: 'rule', field: 'ts', op: 'ne', value: '2026-12-15' },
      { kind: 'rule', field: 'ts', op: 'eq', value: '2026-12-15T10:00:00.000Z' },
      { kind: 'rule', field: 'ts', op: 'lte', value: '2026-12-15' },
      { kind: 'rule', field: 'ts', op: 'gt', value: '2026-12-15' },
      { kind: 'rule', field: 'ts', op: 'lt', value: '2026-12-20T00:00:00.000Z' },
    ]).sql;

    expect(sql).toContain('::date');
    expect(sql).toContain('::timestamptz');
    expect(sql).toContain('t.created_at <');
    expect(sql).toContain('t.created_at >=');
    expect(() => run([{ kind: 'rule', field: 'dOnly', op: 'eq', value: 123 }])).toThrowError(
      DomainException,
    );
    expect(() =>
      run([{ kind: 'rule', field: 'dOnly', op: 'contains', value: '2026' }]),
    ).toThrowError(DomainException);
  });

  it('строит SQL для numeric, uuid/text, boolean, department и массивов деревьев', () => {
    const sql = run([
      { kind: 'rule', field: 'num', op: 'between', value: { from: 1, to: 10 } },
      { kind: 'rule', field: 'num', op: 'eq', value: 5 },
      { kind: 'rule', field: 'num', op: 'ne', value: 0 },
      { kind: 'rule', field: 'num', op: 'gte', value: 2 },
      { kind: 'rule', field: 'uid', op: 'in', value: [U1] },
      { kind: 'rule', field: 'uid', op: 'not_in', value: [] },
      { kind: 'rule', field: 'txt', op: 'empty' },
      { kind: 'rule', field: 'txt', op: 'not_empty' },
      { kind: 'rule', field: 'txt', op: 'not_contains', value: 'черновик' },
      { kind: 'rule', field: 'flag', op: 'eq', value: true },
      { kind: 'rule', field: 'flag', op: 'ne', value: false },
      {
        kind: 'rule',
        field: 'dept',
        op: 'in',
        value: [{ kind: 'department', id: DEPT_1, includeSubdepartments: false }],
      },
      { kind: 'rule', field: 'dept', op: 'not_in', value: [{ kind: 'role', id: U1 }] },
    ]).sql;

    expect(sql).toContain('t.number >= ');
    expect(sql).toContain('::uuid[]');
    expect(sql).toContain('btrim(t.title)');
    expect(sql).toContain('::boolean');
    expect(sql).toContain('t.dept_id = ANY(');

    // Ошибки типов/операторов и массив из нескольких деревьев
    expect(() =>
      run([{ kind: 'rule', field: 'num', op: 'between', value: { from: 'a' } as never }]),
    ).toThrowError(DomainException);
    expect(() => run([{ kind: 'rule', field: 'num', op: 'contains', value: 1 }])).toThrowError(
      DomainException,
    );
    expect(() => run([{ kind: 'rule', field: 'uid', op: 'contains', value: U1 }])).toThrowError(
      DomainException,
    );
    expect(() => run([{ kind: 'rule', field: 'flag', op: 'eq', value: 'yes' }])).toThrowError(
      DomainException,
    );
    expect(() => run([{ kind: 'rule', field: 'flag', op: 'gt', value: true }])).toThrowError(
      DomainException,
    );
    expect(() => run([{ kind: 'rule', field: 'dept', op: 'gt', value: DEPT_1 }])).toThrowError(
      DomainException,
    );

    const multi = filterTreeSql(
      [
        {
          kind: 'group',
          logic: 'and',
          items: [{ kind: 'rule', field: 'num', op: 'eq', value: 1 }],
        },
        { kind: 'group', logic: 'or', items: [{ kind: 'rule', field: 'num', op: 'eq', value: 2 }] },
      ],
      spec,
    );
    expect(multi.sql).toContain('AND');
    expect(filterTreeSql([], spec).sql).toBe('true');
  });
});

describe('filter-tree-cf-ops: ancestor.* и ind.* (#1319)', () => {
  it('строит SQL и проверяет ошибки для ancestor.<kindId>', () => {
    const anc = `ancestor.${KIND_1}`;
    const sql = run([
      { kind: 'rule', field: anc, op: 'empty' },
      { kind: 'rule', field: anc, op: 'not_empty' },
      { kind: 'rule', field: anc, op: 'eq', value: U1 },
      { kind: 'rule', field: anc, op: 'ne', value: U1 },
      { kind: 'rule', field: anc, op: 'in', value: [U1] },
      { kind: 'rule', field: anc, op: 'not_in', value: [] },
    ]).sql;
    expect(sql).toContain('t.ancestor_map');
    expect(sql).toContain('ANY(');

    expect(() => run([{ kind: 'rule', field: anc, op: 'eq', value: 10 }])).toThrowError(
      DomainException,
    );
    expect(() => run([{ kind: 'rule', field: anc, op: 'gt', value: U1 }])).toThrowError(
      DomainException,
    );
    expect(run([{ kind: 'rule', field: `ancestor.${U1}`, op: 'eq', value: U1 }], true).sql).toBe(
      '(true)',
    );
    expect(() =>
      run([{ kind: 'rule', field: `ancestor.${U1}`, op: 'eq', value: U1 }], false),
    ).toThrowError(DomainException);
  });

  it('строит SQL и проверяет ошибки для ind.<uuid> всех типов', () => {
    const sql = run([
      { kind: 'rule', field: `ind.${IND_NUM}`, op: 'empty' },
      { kind: 'rule', field: `ind.${IND_NUM}`, op: 'not_empty' },
      { kind: 'rule', field: `ind.${IND_NUM}`, op: 'eq', value: 10 },
      { kind: 'rule', field: `ind.${IND_NUM}`, op: 'between', value: { from: 1, to: 100 } },
      { kind: 'rule', field: `ind.${IND_NUM}`, op: 'gte', value: 5 },
      {
        kind: 'rule',
        field: `ind.${IND_MONEY}`,
        op: 'eq',
        value: { amount: 50, currencyId: CUR_BYN },
      },
      {
        kind: 'rule',
        field: `ind.${IND_MONEY}`,
        op: 'lt',
        value: { amount: 90, currencyId: CUR_BYN },
      },
      { kind: 'rule', field: `ind.${IND_DT}`, op: 'date_relative', value: { preset: 'today' } },
      {
        kind: 'rule',
        field: `ind.${IND_DT}`,
        op: 'between',
        value: { from: '2026-12-01', to: '2026-12-15' },
      },
      {
        kind: 'rule',
        field: `ind.${IND_DT}`,
        op: 'between',
        value: { from: '2026-12-01T00:00:00Z', to: '2026-12-15T00:00:00Z' },
      },
      { kind: 'rule', field: `ind.${IND_BOOL}`, op: 'ne', value: true },
      { kind: 'rule', field: `ind.${IND_TXT}`, op: 'contains', value: 'итог' },
      { kind: 'rule', field: `ind.${IND_TXT}`, op: 'not_contains', value: 'нет' },
      { kind: 'rule', field: `ind.${IND_TXT}`, op: 'gt', value: 'A' },
    ]).sql;

    expect(sql).toContain('n.indicator_values');
    expect(sql).toContain('ILIKE');
    expect(sql).toContain('currencyId');

    // Числовое сравнение денежного показателя и денежного кастомного поля по `amount` без 422 (#1919).
    const moneyNumSql = run([
      { kind: 'rule', field: `ind.${IND_MONEY}`, op: 'eq', value: 100 },
      { kind: 'rule', field: `ind.${IND_MONEY}`, op: 'gte', value: 50 },
      { kind: 'rule', field: `ind.${IND_MONEY}`, op: 'between', value: { from: 10, to: 500 } },
    ]);
    expect(moneyNumSql.sql).toContain("amount')::numeric ELSE NULL END) =");
    expect(moneyNumSql.sql).toContain("amount')::numeric ELSE NULL END) >=");
    expect(moneyNumSql.sql).toContain("amount')::numeric ELSE NULL END) <=");
    expect(moneyNumSql.values).toContain(100);
    expect(moneyNumSql.values).toContain(50);

    try {
      run([{ kind: 'rule', field: `ind.${U1}`, op: 'eq', value: 'x' }], false);
      expect.unreachable('expected 422');
    } catch (err) {
      expect((err as DomainException).code).toBe(ErrorCode.LIST_FIELD_INVALID);
    }
    expect(run([{ kind: 'rule', field: `ind.${U1}`, op: 'eq', value: 'x' }], true).sql).toBe(
      '(true)',
    );
    expect(() =>
      run([{ kind: 'rule', field: `ind.${IND_MONEY}`, op: 'eq', value: 'bad' }]),
    ).toThrowError(DomainException);
    expect(() =>
      run([{ kind: 'rule', field: `ind.${IND_MONEY}`, op: 'gte', value: Number.NaN }]),
    ).toThrowError(DomainException);
    expect(() =>
      run([{ kind: 'rule', field: `ind.${IND_NUM}`, op: 'eq', value: 'bad' }]),
    ).toThrowError(DomainException);
    expect(() =>
      run([{ kind: 'rule', field: `ind.${IND_TXT}`, op: 'in', value: ['a'] }]),
    ).toThrowError(DomainException);
    expect(() =>
      run([{ kind: 'rule', field: `ind.${IND_TXT}`, op: 'contains', value: 1 }]),
    ).toThrowError(DomainException);
  });
});
