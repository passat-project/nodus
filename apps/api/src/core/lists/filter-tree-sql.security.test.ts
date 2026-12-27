import { describe, expect, it } from 'vitest';
import { BUILTIN_TASK_RECENT_14D_TREE, ErrorCode, type FilterGroup } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { DomainException } from '../errors/domain-exception.js';
import type { ResolvedActorResult } from '../ports/filter-actor-resolver.port.js';
import { evalFilterTree, type FilterEvalSpec } from './filter-tree-eval.js';
import { filterTreeSql, type FilterSqlSpec } from './filter-tree-sql.js';
import type { ListCfDef } from './list-ext-sql.js';

const CF_TEXT = '00000000-0000-4000-8000-000000000011';
const CF_MONEY = '00000000-0000-4000-8000-000000000012';
const CF_REF = '00000000-0000-4000-8000-000000000013';
const CF_DELETED = '00000000-0000-4000-8000-000000000099';
const CUR_BYN = '00000000-0000-4000-8000-000000000021';
const U1 = '00000000-0000-4000-8000-000000000101';
const U2 = '00000000-0000-4000-8000-000000000102';
const DEPT1 = '00000000-0000-4000-8000-000000000201';

const defs = new Map<string, Pick<ListCfDef, 'id' | 'type' | 'settings'>>([
  [CF_TEXT, { id: CF_TEXT, type: 'text', settings: {} }],
  [CF_MONEY, { id: CF_MONEY, type: 'money', settings: {} }],
  [CF_REF, { id: CF_REF, type: 'counterparty', settings: {} }],
]);

const spec: FilterSqlSpec = {
  cfColumn: Prisma.sql`t.custom_fields`,
  defs: defs as never,
  fields: {
    title: { kind: 'text', expr: Prisma.sql`t.title` },
    systemState: { kind: 'enum', expr: Prisma.sql`t.system_state` },
    completedAt: { kind: 'timestamptz', expr: Prisma.sql`t.completed_at` },
    deadline: { kind: 'timestamptz', expr: Prisma.sql`t.deadline` },
    assignee: { kind: 'actor', expr: Prisma.sql`t.assignee_id` },
    number: { kind: 'numeric', expr: Prisma.sql`t.number` },
  },
};

const resolved: ResolvedActorResult = {
  userIdsByToken: new Map([
    ['me', [U1]],
    [`dept:${DEPT1}:1`, [U1, U2]],
  ]),
  deptIdsByToken: new Map([[`dept:${DEPT1}:1`, [DEPT1]]]),
};

describe('filterTreeSql (Контур А, I-F3, #1319)', () => {
  it('параметризует пользовательский ввод и не допускает SQL-инъекцию в Prisma.Sql', () => {
    const evil = `'; DROP TABLE tasks; -- %_`;
    const tree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [{ kind: 'rule', field: 'title', op: 'contains', value: evil }],
    };
    const sql = filterTreeSql(tree, spec, resolved);
    expect(sql.sql).not.toContain('DROP TABLE');
    expect(sql.values).toHaveLength(1);
    expect(String(sql.values[0])).toContain('\\%\\_');
  });

  it('генерирует OR-дерево для BUILTIN_TASK_RECENT_14D_TREE с полуинтервалом в Europe/Minsk', () => {
    const now = new Date('2026-12-14T21:30:00.000Z'); // 2026-12-15 00:30 Minsk
    const sql = filterTreeSql(BUILTIN_TASK_RECENT_14D_TREE, spec, resolved, now);
    expect(sql.sql).toContain('OR');
    expect(sql.sql).toContain('t.system_state IS NULL OR NOT');
    expect(sql.sql).toContain('t.completed_at >=');
    expect(sql.sql).toContain('t.completed_at <');
    const dates = sql.values.filter((v): v is Date => v instanceof Date);
    expect(dates[0]?.toISOString()).toBe('2026-12-01T21:00:00.000Z');
    expect(dates[1]?.toISOString()).toBe('2026-12-15T21:00:00.000Z');
  });

  it('использует GIN @> для ссылочного кастомного поля и разворачивает ActorToken', () => {
    const tree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [
        { kind: 'rule', field: `cf.${CF_REF}`, op: 'in', value: [U1] },
        {
          kind: 'rule',
          field: 'assignee',
          op: 'eq',
          value: { kind: 'department', id: DEPT1, includeSubdepartments: true },
        },
        {
          kind: 'rule',
          field: `cf.${CF_MONEY}`,
          op: 'between',
          value: {
            from: { amount: 100, currencyId: CUR_BYN },
            to: { amount: 500, currencyId: CUR_BYN },
          },
        },
      ],
    };
    const sql = filterTreeSql(tree, spec, resolved);
    expect(sql.sql).toContain('@>');
    expect(sql.sql).toContain('t.assignee_id = ANY(');
    expect(sql.values).toContainEqual([U1, U2]);
  });

  it('бросает 422 на неизвестное поле и пропускает удалённый cf.* при tolerateUnknownCustomFields=true', () => {
    const badSys: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [{ kind: 'rule', field: 'unknownField', op: 'eq', value: 'x' }],
    };
    expect(() => filterTreeSql(badSys, spec)).toThrowError(DomainException);

    const deletedCf: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [{ kind: 'rule', field: `cf.${CF_DELETED}`, op: 'eq', value: 'x' }],
    };
    try {
      filterTreeSql(deletedCf, spec, resolved, new Date(), { tolerateUnknownCustomFields: false });
      expect.unreachable('expected 422');
    } catch (err) {
      expect(err).toBeInstanceOf(DomainException);
      expect((err as DomainException).code).toBe(ErrorCode.LIST_FIELD_INVALID);
    }

    const tolerated = filterTreeSql(deletedCf, spec, resolved, new Date(), {
      tolerateUnknownCustomFields: true,
    });
    expect(tolerated.sql).toBe('(true)');
  });
});

describe('evalFilterTree (Контур Б — пост-масочная приватность, I-F4, #1319)', () => {
  interface BookingDto {
    title: string | null;
    holderUserId: string | null;
    customFields: Record<string, unknown> | null;
  }

  const evalSpec: FilterEvalSpec<BookingDto> = {
    fields: {
      title: { kind: 'scalar', get: (b) => b.title },
      holderUserId: { kind: 'actor', get: (b) => b.holderUserId },
    },
    getCustomFields: (b) => b.customFields,
  };

  it('zero-oracle: скрытая бронь с занулёнными полями не находится подбором текста/cf.*', () => {
    const masked: BookingDto = { title: null, holderUserId: U2, customFields: null };
    const visible: BookingDto = {
      title: 'Поездка на объект Школа',
      holderUserId: U1,
      customFields: { [CF_TEXT]: 'Школа' },
    };

    const tree: FilterGroup = {
      kind: 'group',
      logic: 'or',
      items: [
        { kind: 'rule', field: 'title', op: 'contains', value: 'школа' },
        { kind: 'rule', field: `cf.${CF_TEXT}`, op: 'contains', value: 'школа' },
      ],
    };

    expect(evalFilterTree(tree, masked, evalSpec, resolved)).toBe(false);
    expect(evalFilterTree(tree, visible, evalSpec, resolved)).toBe(true);
  });

  it('отклоняет Object.prototype имена полей, невалидные UUID и невалидные даты с 422', () => {
    for (const badField of ['toString', 'constructor', 'valueOf']) {
      const protoTree: FilterGroup = {
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: badField, op: 'empty' }],
      };
      expect(() => filterTreeSql(protoTree, spec)).toThrowError(DomainException);
      expect(() =>
        evalFilterTree(
          protoTree,
          { title: null },
          { fields: { title: { kind: 'scalar', get: (r) => r.title } } },
        ),
      ).toThrowError(DomainException);
    }

    const badUuidTree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [{ kind: 'rule', field: 'assignee', op: 'eq', value: 'not-a-uuid' }],
    };
    expect(() => filterTreeSql(badUuidTree, spec)).toThrowError(DomainException);

    const dateSpec: FilterSqlSpec = {
      fields: {
        due: { kind: 'date', expr: Prisma.sql`t.due` },
        ts: { kind: 'timestamptz', expr: Prisma.sql`t.ts` },
      },
    };
    expect(() =>
      filterTreeSql(
        {
          kind: 'group',
          logic: 'and',
          items: [{ kind: 'rule', field: 'due', op: 'eq', value: '2026-99-99' }],
        },
        dateSpec,
      ),
    ).toThrowError(DomainException);
    expect(() =>
      filterTreeSql(
        {
          kind: 'group',
          logic: 'and',
          items: [{ kind: 'rule', field: 'ts', op: 'gte', value: 'not-a-date' }],
        },
        dateSpec,
      ),
    ).toThrowError(DomainException);
    // W3-02-2: год 0000 и отрицательный год отклоняются (422 вместо PG 22008 -> 500, #1918).
    for (const badDate of ['0000-01-01', '0000-01-01T00:00:00Z', '-000001-01-01T00:00:00Z']) {
      expect(() =>
        filterTreeSql(
          {
            kind: 'group',
            logic: 'and',
            items: [{ kind: 'rule', field: 'ts', op: 'gte', value: badDate }],
          },
          dateSpec,
        ),
      ).toThrowError(DomainException);
    }
  });

  it('evalFilterTree разворачивает ActorToken и календарный день для cf.* (Контур Б)', () => {
    const cfActorId = '00000000-0000-4000-8000-000000000901';
    const cfDtId = '00000000-0000-4000-8000-000000000902';
    const u1 = '00000000-0000-4000-8000-000000000011';
    const evalSpec: FilterEvalSpec<{ cf: Record<string, unknown> }> = {
      fields: {},
      getCustomFields: (r) => r.cf,
    };
    const resolved: ResolvedActorResult = {
      userIdsByToken: new Map([['me', [u1]]]),
      deptIdsByToken: new Map(),
    };
    const row = { cf: { [cfActorId]: u1, [cfDtId]: '2026-12-15T10:30:00.000Z' } };
    expect(
      evalFilterTree(
        {
          kind: 'group',
          logic: 'and',
          items: [
            { kind: 'rule', field: `cf.${cfActorId}`, op: 'in', value: [{ kind: 'me' }] },
            { kind: 'rule', field: `cf.${cfDtId}`, op: 'eq', value: '2026-12-15' },
          ],
        },
        row,
        evalSpec,
        resolved,
      ),
    ).toBe(true);
  });
});
