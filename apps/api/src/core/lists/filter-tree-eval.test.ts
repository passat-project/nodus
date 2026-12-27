import { describe, expect, it } from 'vitest';
import { ErrorCode, type FilterGroup } from '@nodus/contracts';

import { DomainException } from '../errors/domain-exception.js';
import type { ResolvedActorResult } from '../ports/filter-actor-resolver.port.js';
import { evalFilterTree, type FilterEvalSpec } from './filter-tree-eval.js';

const U1 = '00000000-0000-4000-8000-000000000101';
const U2 = '00000000-0000-4000-8000-000000000102';
const DEPT_1 = '00000000-0000-4000-8000-000000000201';
const CUR_BYN = '00000000-0000-4000-8000-000000000301';
const CF_1 = '00000000-0000-4000-8000-000000000401';

/** Тестовая DTO-модель для пост-масочной оценки фильтров Контура Б. */
interface TestRow {
  title: string | null;
  count: number | null;
  active: boolean | null;
  when: Date | string | null;
  tags: string[];
  owner: string | string[] | null;
  dept: string | null;
  cf?: Record<string, unknown> | null;
}

/** Спецификация полей тестовой записи. */
const spec: FilterEvalSpec<TestRow> = {
  fields: {
    title: { kind: 'scalar', get: (r) => r.title },
    count: { kind: 'numeric', get: (r) => r.count },
    active: { kind: 'boolean', get: (r) => r.active },
    when: { kind: 'date', get: (r) => r.when },
    tags: { kind: 'array', get: (r) => r.tags },
    owner: { kind: 'actor', get: (r) => r.owner },
    dept: { kind: 'department', get: (r) => r.dept },
  },
  getCustomFields: (r) => r.cf,
};

/** Таблица развёрнутых токенов актёров и отделов. */
const resolved: ResolvedActorResult = {
  userIdsByToken: new Map([['me', [U1]]]),
  deptIdsByToken: new Map([[`dept:${DEPT_1}:0`, [DEPT_1]]]),
};

/** Базовая запись и фиксированный момент времени (2026-12-15 12:00 Minsk). */
const baseRow: TestRow = {
  title: 'Проверка Акта',
  count: 10,
  active: true,
  when: '2026-12-15T09:00:00.000Z',
  tags: ['a', 'b'],
  owner: U1,
  dept: DEPT_1,
  cf: { [CF_1]: { amount: 250, currencyId: CUR_BYN } },
};
const now = new Date('2026-12-15T09:00:00.000Z');
const evalOne = (tree: FilterGroup, row: TestRow = baseRow) =>
  evalFilterTree(tree, row, spec, resolved, now);

describe('evalFilterTree: группы, ошибки и cf.* (#1319)', () => {
  it('поддерживает пустые деревья, массив деревьев, OR-группы и пустые подгруппы', () => {
    expect(evalFilterTree(null, baseRow, spec)).toBe(true);
    expect(evalFilterTree([null, undefined], baseRow, spec)).toBe(true);

    const t1: FilterGroup = {
      kind: 'group',
      logic: 'or',
      items: [
        { kind: 'group', logic: 'and', items: [] },
        { kind: 'rule', field: 'title', op: 'eq', value: 'Нет' },
      ],
    };
    // Пустая подгруппа отфильтровывается normalizeFilterTree, остаётся только правило 'Нет' -> false
    expect(evalFilterTree([t1], baseRow, spec)).toBe(false);
    expect(
      evalFilterTree(
        { kind: 'group', logic: 'or', items: [{ kind: 'group', logic: 'and', items: [] }] },
        baseRow,
        spec,
      ),
    ).toBe(true);

    const nestedOr: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [
        {
          kind: 'group',
          logic: 'or',
          items: [
            { kind: 'rule', field: 'count', op: 'eq', value: 99 },
            { kind: 'rule', field: 'active', op: 'eq', value: true },
          ],
        },
        {
          kind: 'group',
          logic: 'and',
          items: [
            { kind: 'rule', field: 'active', op: 'ne', value: false },
            { kind: 'rule', field: 'title', op: 'contains', value: 'акта' },
          ],
        },
      ],
    };
    expect(evalOne(nestedOr)).toBe(true);
  });

  it('бросает 422 на неизвестное поле и неподдерживаемый cf.* без tolerateUnknownCustomFields', () => {
    expect(() =>
      evalOne({
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: 'nope', op: 'eq', value: 1 }],
      }),
    ).toThrowError(DomainException);

    const noCfSpec: FilterEvalSpec<TestRow> = { fields: spec.fields };
    const cfTree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [{ kind: 'rule', field: `cf.${CF_1}`, op: 'not_empty' }],
    };
    try {
      evalFilterTree(cfTree, baseRow, noCfSpec);
      expect.unreachable('expected 422');
    } catch (err) {
      expect((err as DomainException).code).toBe(ErrorCode.LIST_FIELD_INVALID);
    }
    expect(
      evalFilterTree(cfTree, baseRow, noCfSpec, resolved, now, {
        tolerateUnknownCustomFields: true,
      }),
    ).toBe(true);
  });
});

describe('evalFilterTree: операторы scalar/number/boolean/array/actor (#1319)', () => {
  it('корректно оценивает empty/not_empty, in/not_in, contains/not_contains, eq/ne', () => {
    const emptyRow: TestRow = { ...baseRow, title: '   ', tags: [], count: null, cf: null };
    expect(
      evalOne(
        { kind: 'group', logic: 'and', items: [{ kind: 'rule', field: 'title', op: 'empty' }] },
        emptyRow,
      ),
    ).toBe(true);
    expect(
      evalOne(
        { kind: 'group', logic: 'and', items: [{ kind: 'rule', field: 'tags', op: 'empty' }] },
        emptyRow,
      ),
    ).toBe(true);
    expect(
      evalOne(
        { kind: 'group', logic: 'and', items: [{ kind: 'rule', field: 'count', op: 'not_empty' }] },
        emptyRow,
      ),
    ).toBe(false);
    expect(
      evalOne(
        {
          kind: 'group',
          logic: 'and',
          items: [{ kind: 'rule', field: 'title', op: 'not_contains', value: 'акт' }],
        },
        emptyRow,
      ),
    ).toBe(true);
    expect(
      evalOne({
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: 'tags', op: 'in', value: ['b', 'c'] }],
      }),
    ).toBe(true);
    expect(
      evalOne({
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: 'tags', op: 'not_in', value: ['z'] }],
      }),
    ).toBe(true);
    expect(
      evalOne({
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: 'title', op: 'in', value: ['Проверка Акта'] }],
      }),
    ).toBe(true);
    expect(
      evalOne({
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: 'tags', op: 'eq', value: 'a' }],
      }),
    ).toBe(true);
    expect(
      evalOne(
        {
          kind: 'group',
          logic: 'and',
          items: [{ kind: 'rule', field: 'title', op: 'eq', value: 'Нет' }],
        },
        emptyRow,
      ),
    ).toBe(false);
  });

  it('оценивает actor и department поля (скаляр, массив, ActorToken, ошибки)', () => {
    expect(
      evalOne({
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: 'owner', op: 'eq', value: { kind: 'me' } }],
      }),
    ).toBe(true);
    expect(
      evalOne(
        {
          kind: 'group',
          logic: 'and',
          items: [{ kind: 'rule', field: 'owner', op: 'in', value: [U1, U2] }],
        },
        { ...baseRow, owner: [U2] },
      ),
    ).toBe(true);
    expect(
      evalOne({
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: 'owner', op: 'ne', value: U2 }],
      }),
    ).toBe(true);
    expect(
      evalOne({
        kind: 'group',
        logic: 'and',
        items: [
          {
            kind: 'rule',
            field: 'dept',
            op: 'not_in',
            value: [{ kind: 'department', id: DEPT_1, includeSubdepartments: false }],
          },
        ],
      }),
    ).toBe(false);
    expect(
      evalOne(
        {
          kind: 'group',
          logic: 'and',
          items: [{ kind: 'rule', field: 'owner', op: 'eq', value: U1 }],
        },
        { ...baseRow, owner: null },
      ),
    ).toBe(false);
    expect(() =>
      evalOne({
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: 'owner', op: 'contains', value: U1 }],
      }),
    ).toThrowError(DomainException);
  });

  it('поддерживает числовое сравнение суммы amount для денежных cf.* (#1919)', () => {
    const cfField = `cf.${CF_1}`;
    const check = (
      op: 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte' | 'between',
      value: number | { from: number; to: number } | { amount: number; currencyId: string },
    ) =>
      evalOne({
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: cfField, op, value }],
      });
    expect(check('eq', 250)).toBe(true);
    expect(check('eq', 100)).toBe(false);
    expect(check('ne', 100)).toBe(true);
    expect(check('gt', 200)).toBe(true);
    expect(check('lte', 250)).toBe(true);
    expect(check('lt', 200)).toBe(false);
    expect(check('between', { from: 200, to: 300 })).toBe(true);
    expect(check('between', { from: 300, to: 400 })).toBe(false);
    expect(check('eq', { amount: 250, currencyId: CUR_BYN })).toBe(true);
    expect(check('eq', { amount: 250, currencyId: '00000000-0000-4000-8000-000000000399' })).toBe(
      false,
    );
  });
});
