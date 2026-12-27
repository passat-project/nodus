import { describe, expect, it } from 'vitest';
import type { FilterGroup } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { DomainException } from '../errors/domain-exception.js';
import type { ResolvedActorResult } from '../ports/filter-actor-resolver.port.js';
import { cfFilledSql, expandDynamicIds } from './filter-tree-cf-ops.js';
import { filterTreeSql, type FilterSqlSpec } from './filter-tree-sql.js';
import type { ListCfDef } from './list-ext-sql.js';

const U1 = '00000000-0000-4000-8000-000000000101';
const U2 = '00000000-0000-4000-8000-000000000102';
const DEPT_1 = '00000000-0000-4000-8000-000000000201';
const CUR_BYN = '00000000-0000-4000-8000-000000000301';

/** Набор определений кастомных атрибутов всех поддерживаемых типов (18 шт.). */
const CF_TYPES = [
  'text',
  'number',
  'money',
  'duration',
  'date',
  'datetime',
  'bool',
  'enum',
  'user',
  'department',
  'project',
  'counterparty',
  'task',
  'letter',
  'node',
  'registry_row',
] as const;

const MULTI_ENUM_ID = '00000000-0000-4000-8000-000000001091';
const MULTI_USER_ID = '00000000-0000-4000-8000-000000001092';
const MULTI_PROJECT_ID = '00000000-0000-4000-8000-000000001093';

/** Генерирует детерминированный UUID для каждого типа кастомного поля. */
const cfId = (idx: number) => `00000000-0000-4000-8000-0000000010${String(idx).padStart(2, '0')}`;
const idByType = Object.fromEntries(CF_TYPES.map((t, i) => [t, cfId(i + 1)])) as Record<
  (typeof CF_TYPES)[number],
  string
>;

const defs = new Map<string, ListCfDef>([
  ...CF_TYPES.map(
    (type) => [idByType[type], { id: idByType[type], type, settings: {} } as ListCfDef] as const,
  ),
  [MULTI_ENUM_ID, { id: MULTI_ENUM_ID, type: 'enum', settings: { multiple: true } }],
  [MULTI_USER_ID, { id: MULTI_USER_ID, type: 'user', settings: { multiple: true } }],
  [MULTI_PROJECT_ID, { id: MULTI_PROJECT_ID, type: 'project', settings: { multiple: true } }],
]);

const spec: FilterSqlSpec = {
  cfColumn: Prisma.sql`t.custom_fields`,
  defs,
  fields: {},
};

const resolved: ResolvedActorResult = {
  userIdsByToken: new Map([
    ['me', [U1]],
    [`user:${U2}`, [U2]],
  ]),
  deptIdsByToken: new Map([[`dept:${DEPT_1}:1`, [DEPT_1]]]),
};
const now = new Date('2026-12-15T09:00:00.000Z');
const run = (items: FilterGroup['items'], tolerate = false) =>
  filterTreeSql({ kind: 'group', logic: 'and', items }, spec, resolved, now, {
    tolerateUnknownCustomFields: tolerate,
  });

describe('filter-tree-cf-sql: все 18 типов кастомных полей (#1319)', () => {
  it('строит SQL для text, number, duration, money, date, datetime и bool', () => {
    const sql = run([
      { kind: 'rule', field: `cf.${idByType.text}`, op: 'empty' },
      { kind: 'rule', field: `cf.${idByType.text}`, op: 'not_empty' },
      { kind: 'rule', field: `cf.${idByType.text}`, op: 'contains', value: 'договор' },
      { kind: 'rule', field: `cf.${idByType.text}`, op: 'not_contains', value: 'черновик' },
      { kind: 'rule', field: `cf.${idByType.text}`, op: 'eq', value: 'ГОСТ' },
      { kind: 'rule', field: `cf.${idByType.text}`, op: 'ne', value: 'ТУ' },
      { kind: 'rule', field: `cf.${idByType.number}`, op: 'eq', value: 10 },
      { kind: 'rule', field: `cf.${idByType.number}`, op: 'between', value: { from: 1, to: 100 } },
      { kind: 'rule', field: `cf.${idByType.duration}`, op: 'gt', value: 60 },
      {
        kind: 'rule',
        field: `cf.${idByType.money}`,
        op: 'eq',
        value: { amount: 500, currencyId: CUR_BYN },
      },
      {
        kind: 'rule',
        field: `cf.${idByType.money}`,
        op: 'ne',
        value: { amount: 0, currencyId: CUR_BYN },
      },
      {
        kind: 'rule',
        field: `cf.${idByType.money}`,
        op: 'lte',
        value: { amount: 1000, currencyId: CUR_BYN },
      },
      {
        kind: 'rule',
        field: `cf.${idByType.date}`,
        op: 'date_relative',
        value: { preset: 'today' },
      },
      {
        kind: 'rule',
        field: `cf.${idByType.datetime}`,
        op: 'date_relative',
        value: { preset: 'yesterday' },
      },
      { kind: 'rule', field: `cf.${idByType.datetime}`, op: 'eq', value: '2026-12-15' },
      { kind: 'rule', field: `cf.${idByType.datetime}`, op: 'ne', value: '2026-12-15' },
      {
        kind: 'rule',
        field: `cf.${idByType.datetime}`,
        op: 'between',
        value: { from: '2026-12-01', to: '2026-12-15' },
      },
      { kind: 'rule', field: `cf.${idByType.bool}`, op: 'eq', value: true },
      { kind: 'rule', field: `cf.${idByType.bool}`, op: 'ne', value: false },
    ]).sql;

    expect(sql).toContain('ILIKE');
    expect(sql).toContain('@>');
    expect(sql).toContain('jsonb_typeof');
    expect(sql).toContain('currencyId');
  });

  it('строит SQL для enum, user, department и 5 ссылочных типов в одиночном и множественном режиме (#1748)', () => {
    const sql = run([
      { kind: 'rule', field: `cf.${idByType.enum}`, op: 'in', value: ['a', 'b'] },
      { kind: 'rule', field: `cf.${MULTI_ENUM_ID}`, op: 'in', value: ['x', 'y'] },
      { kind: 'rule', field: `cf.${MULTI_ENUM_ID}`, op: 'not_in', value: ['z'] },
      { kind: 'rule', field: `cf.${idByType.user}`, op: 'eq', value: { kind: 'me' } },
      { kind: 'rule', field: `cf.${idByType.user}`, op: 'ne', value: { kind: 'role', id: U1 } },
      { kind: 'rule', field: `cf.${MULTI_USER_ID}`, op: 'in', value: [{ kind: 'user', id: U2 }] },
      { kind: 'rule', field: `cf.${MULTI_USER_ID}`, op: 'eq', value: { kind: 'me' } },
      { kind: 'rule', field: `cf.${MULTI_USER_ID}`, op: 'eq', value: { kind: 'role', id: U1 } },
      { kind: 'rule', field: `cf.${MULTI_PROJECT_ID}`, op: 'eq', value: U1 },
      { kind: 'rule', field: `cf.${MULTI_PROJECT_ID}`, op: 'in', value: [U1, U2] },
      {
        kind: 'rule',
        field: `cf.${idByType.department}`,
        op: 'in',
        value: [{ kind: 'department', id: DEPT_1, includeSubdepartments: true }],
      },
      { kind: 'rule', field: `cf.${idByType.department}`, op: 'not_in', value: [DEPT_1] },
      { kind: 'rule', field: `cf.${idByType.project}`, op: 'eq', value: U1 },
      { kind: 'rule', field: `cf.${idByType.counterparty}`, op: 'in', value: [U1] },
      { kind: 'rule', field: `cf.${idByType.task}`, op: 'not_in', value: [] },
      { kind: 'rule', field: `cf.${idByType.letter}`, op: 'in', value: [] },
      { kind: 'rule', field: `cf.${idByType.node}`, op: 'eq', value: U1 },
      { kind: 'rule', field: `cf.${idByType.registry_row}`, op: 'ne', value: U2 },
    ]).sql;

    expect(sql).toContain('@> ?::jsonb');
    expect(sql).toContain('OR');
    expect(sql).toContain('AND true');
    expect(sql).toContain('AND false');
  });

  it('проверяет ошибки несовместимых значений/операторов, cfFilledSql и expandDynamicIds', () => {
    expect(cfFilledSql(Prisma.sql`t.cf`, idByType.text).sql).toContain('CASE jsonb_typeof');
    expect(
      expandDynamicIds(
        [
          U1,
          { kind: 'department', id: DEPT_1, includeSubdepartments: true },
          { kind: 'role', id: U2 },
        ],
        resolved,
        true,
      ),
    ).toEqual([U1, DEPT_1]);

    expect(() =>
      run([
        {
          kind: 'rule',
          field: `cf.${idByType.text}`,
          op: 'date_relative',
          value: { preset: 'today' },
        },
      ]),
    ).toThrowError(DomainException);
    expect(() =>
      run([{ kind: 'rule', field: `cf.${idByType.text}`, op: 'contains', value: 123 }]),
    ).toThrowError(DomainException);
    expect(() =>
      run([{ kind: 'rule', field: `cf.${idByType.bool}`, op: 'eq', value: 'true' }]),
    ).toThrowError(DomainException);
    expect(() =>
      run([{ kind: 'rule', field: `cf.${idByType.money}`, op: 'gt', value: '100' }]),
    ).toThrowError(DomainException);
    // Числовое сравнение суммы для денежного поля поддерживается напрямую через безопасный CASE WHEN (#1919).
    const moneyNum = run([{ kind: 'rule', field: `cf.${idByType.money}`, op: 'gt', value: 100 }]);
    expect(moneyNum.sql).toContain("amount')::numeric ELSE NULL END) >");
    expect(moneyNum.values).toContain(100);
    expect(() =>
      run([{ kind: 'rule', field: `cf.${idByType.number}`, op: 'gt', value: '100' }]),
    ).toThrowError(DomainException);
  });
});
