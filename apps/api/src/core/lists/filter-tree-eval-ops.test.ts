import { describe, expect, it } from 'vitest';
import type { FilterGroup, FilterOp } from '@nodus/contracts';

import type { ResolvedActorResult } from '../ports/filter-actor-resolver.port.js';
import { evalFilterTree, type FilterEvalSpec } from './filter-tree-eval.js';

const U1 = '00000000-0000-4000-8000-000000000101';
const U2 = '00000000-0000-4000-8000-000000000102';
const DEPT_1 = '00000000-0000-4000-8000-000000000201';
const CUR_BYN = '00000000-0000-4000-8000-000000000301';
const CUR_USD = '00000000-0000-4000-8000-000000000302';
const CF_1 = '00000000-0000-4000-8000-000000000401';
const CF_USER = '00000000-0000-4000-8000-000000000402';
const CF_DEPT = '00000000-0000-4000-8000-000000000403';
const CF_DT = '00000000-0000-4000-8000-000000000404';

/** Тестовая DTO-модель для числовых, датовых и денежных операторов Контура Б. */
interface TestRow {
  count: number | null;
  active: boolean | null;
  when: Date | string | null;
  cf?: Record<string, unknown> | null;
}

const spec: FilterEvalSpec<TestRow> = {
  fields: {
    count: { kind: 'numeric', get: (r) => r.count },
    active: { kind: 'boolean', get: (r) => r.active },
    when: { kind: 'date', get: (r) => r.when },
  },
  getCustomFields: (r) => r.cf,
};

const resolved: ResolvedActorResult = {
  userIdsByToken: new Map([
    ['me', [U1]],
    [`user:${U2}`, [U2]],
    [`dept:${DEPT_1}:0`, [U1]],
  ]),
  deptIdsByToken: new Map([[`dept:${DEPT_1}:0`, [DEPT_1]]]),
};

const baseRow: TestRow = {
  count: 10,
  active: true,
  when: '2026-12-15T09:00:00.000Z',
  cf: { [CF_1]: { amount: 250, currencyId: CUR_BYN } },
};
const now = new Date('2026-12-15T09:00:00.000Z');
const rule = (field: string, op: FilterOp, value?: unknown): FilterGroup => ({
  kind: 'group',
  logic: 'and',
  items: [{ kind: 'rule', field, op, ...(value !== undefined ? { value: value as never } : {}) }],
});
const evalOne = (tree: FilterGroup, row: TestRow = baseRow) =>
  evalFilterTree(tree, row, spec, resolved, now);

/** Unit-тесты операторов сравнения, дат и `MoneyValue` в `evalFilterTree` (#1319). */
describe('evalFilterTree: диапазоны, даты и MoneyValue (#1319)', () => {
  it('оценивает gt/gte/lt/lte и between для чисел', () => {
    expect(evalOne(rule('count', 'gt', 5))).toBe(true);
    expect(evalOne(rule('count', 'gte', 10))).toBe(true);
    expect(evalOne(rule('count', 'lt', 20))).toBe(true);
    expect(evalOne(rule('count', 'lte', 10))).toBe(true);
    expect(evalOne(rule('count', 'between', { from: 5, to: 15 }))).toBe(true);
    expect(evalOne(rule('count', 'between', { from: 20 }))).toBe(false);
    expect(evalOne(rule('count', 'between', { to: 5 }))).toBe(false);
  });

  it('оценивает даты: date_relative, eq, between, gt и невалидные значения', () => {
    expect(evalOne(rule('when', 'date_relative', { preset: 'today' }))).toBe(true);
    expect(
      evalOne(rule('when', 'date_relative', { preset: 'today' }), { ...baseRow, when: null }),
    ).toBe(false);
    expect(
      evalOne(rule('when', 'eq', '2026-12-15'), {
        ...baseRow,
        when: new Date('2026-12-15T09:00:00.000Z'),
      }),
    ).toBe(true);
    expect(evalOne(rule('when', 'between', { from: '2026-12-14', to: '2026-12-15' }))).toBe(true);
    expect(evalOne(rule('when', 'between', { from: '2026-12-16T00:00:00.000Z' }))).toBe(false);
    expect(evalOne(rule('when', 'between', { to: '2026-12-14T00:00:00.000Z' }))).toBe(false);
    expect(evalOne(rule('when', 'gt', '2026-12-01'))).toBe(true);
    expect(evalOne(rule('when', 'gt', 'bad-date'))).toBe(false);
    expect(evalOne(rule('active', 'between', { from: 1 }))).toBe(false);
    expect(evalOne(rule('active', 'gt', true))).toBe(false);
  });

  it('оценивает MoneyValue в cf.* с учётом валюты', () => {
    expect(evalOne(rule(`cf.${CF_1}`, 'eq', { amount: 250, currencyId: CUR_BYN }))).toBe(true);
    expect(evalOne(rule(`cf.${CF_1}`, 'gte', { amount: 200, currencyId: CUR_BYN }))).toBe(true);
    expect(evalOne(rule(`cf.${CF_1}`, 'gt', { amount: 200, currencyId: CUR_USD }))).toBe(false);
    expect(
      evalOne(
        rule(`cf.${CF_1}`, 'between', {
          from: { amount: 100, currencyId: CUR_BYN },
          to: { amount: 300, currencyId: CUR_BYN },
        }),
      ),
    ).toBe(true);
    expect(
      evalOne(rule(`cf.${CF_1}`, 'between', { from: { amount: 300, currencyId: CUR_BYN } })),
    ).toBe(false);
    expect(
      evalOne(rule(`cf.${CF_1}`, 'between', { to: { amount: 200, currencyId: CUR_BYN } })),
    ).toBe(false);
    expect(
      evalOne(rule(`cf.${CF_1}`, 'between', { from: { amount: 100, currencyId: CUR_USD } })),
    ).toBe(false);
  });

  it('сравнивает datetime с календарным днём YYYY-MM-DD по границам суток (gt/lte/lt/gte)', () => {
    const insideDay: TestRow = {
      ...baseRow,
      when: '2026-12-15T10:30:00.000Z',
      cf: { [CF_DT]: '2026-12-15T10:30:00.000Z' },
    };
    const nextDay: TestRow = { ...baseRow, when: '2026-12-15T22:00:00.000Z' }; // 16.12 01:00 Minsk
    expect(evalOne(rule('when', 'lte', '2026-12-15'), insideDay)).toBe(true);
    expect(evalOne(rule('when', 'gt', '2026-12-15'), insideDay)).toBe(false);
    expect(evalOne(rule('when', 'gte', '2026-12-15'), insideDay)).toBe(true);
    expect(evalOne(rule('when', 'lt', '2026-12-15'), insideDay)).toBe(false);
    expect(evalOne(rule('when', 'gt', '2026-12-15'), nextDay)).toBe(true);
    expect(evalOne(rule('when', 'lte', '2026-12-15'), nextDay)).toBe(false);
    expect(evalOne(rule(`cf.${CF_DT}`, 'lte', '2026-12-15'), insideDay)).toBe(true);
    expect(evalOne(rule(`cf.${CF_DT}`, 'gt', '2026-12-15'), insideDay)).toBe(false);
  });

  it('единообразно резолвит ActorToken в cf.* для user/users (отдел + смешанный массив) и department', () => {
    const row: TestRow = { ...baseRow, cf: { [CF_USER]: U1, [CF_DEPT]: DEPT_1 } };
    const rowU2: TestRow = { ...baseRow, cf: { [CF_USER]: U2 } };
    const deptTok = { kind: 'department' as const, id: DEPT_1, includeSubdepartments: false };
    const mixed = [{ kind: 'user' as const, id: U2 }, deptTok];
    expect(evalOne(rule(`cf.${CF_USER}`, 'in', [deptTok]), row)).toBe(true);
    expect(evalOne(rule(`cf.${CF_USER}`, 'in', mixed), row)).toBe(true);
    expect(evalOne(rule(`cf.${CF_USER}`, 'in', mixed), rowU2)).toBe(true);
    expect(evalOne(rule(`cf.${CF_DEPT}`, 'in', [deptTok]), row)).toBe(true);
  });
});
