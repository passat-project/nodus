import { describe, expect, it } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import {
  assertListField,
  buildStageFlagIndex,
  fieldSql,
  filterSql,
  groupKeySql,
  orderSql,
  totalSelectSql,
  type ListSqlContext,
} from './list-ext-sql.js';

const IND_NUM = '10000000-0000-4000-8000-000000000001';
const IND_TEXT = '10000000-0000-4000-8000-000000000002';
const IND_BOOL = '10000000-0000-4000-8000-000000000003';
const IND_MONEY = '10000000-0000-4000-8000-000000000004';
const IND_HIDDEN = '10000000-0000-4000-8000-000000000099';

function makeCtx(): ListSqlContext {
  return {
    entity: 'folder',
    defs: new Map(),
    systemExpr: { name: { expr: Prisma.sql`n.name`, cast: 'text' } },
    cfColumn: Prisma.sql`n.custom_fields`,
    indicatorColumn: Prisma.sql`n.indicator_values`,
    indicatorDefs: new Map([
      [IND_NUM, { id: IND_NUM, valueKind: 'numeric' }],
      [IND_TEXT, { id: IND_TEXT, valueKind: 'text' }],
      [IND_BOOL, { id: IND_BOOL, valueKind: 'boolean' }],
      [IND_MONEY, { id: IND_MONEY, valueKind: 'money' }],
    ]),
    idExpr: Prisma.sql`n.id`,
    systemPredicates: {},
  };
}

describe('list-ext-sql + list-indicator-sql (#865)', () => {
  it('валидирует известные ind.<uuid> и отклоняет скрытые/неизвестные (422)', () => {
    const ctx = makeCtx();
    expect(() => assertListField(`ind.${IND_NUM}`, ctx)).not.toThrow();
    expect(() => assertListField(`ind.${IND_HIDDEN}`, ctx)).toThrowError(
      expect.objectContaining({ code: ErrorCode.LIST_FIELD_INVALID }),
    );
  });

  it('генерирует типизированные SQL-выражения для сортировки, итогов, группировки и фильтров по ind.<uuid>', () => {
    const ctx = makeCtx();
    const stages = buildStageFlagIndex([]);

    expect(fieldSql(`ind.${IND_NUM}`, ctx).cast).toBe('numeric');
    expect(fieldSql(`ind.${IND_TEXT}`, ctx).cast).toBe('text');

    const order = orderSql([{ field: `ind.${IND_NUM}`, dir: 'desc' }], ctx);
    expect(order.sql).toContain('DESC NULLS LAST');

    const total = totalSelectSql({ fn: 'sum', field: `ind.${IND_NUM}` }, ctx);
    expect(total.sql).toContain('sum(');

    const group = groupKeySql(`ind.${IND_TEXT}`, ctx);
    expect(group.sql).toContain('::text');

    const filter = filterSql(
      [
        { kind: 'field', field: `ind.${IND_NUM}`, op: 'gte', value: 5 },
        { kind: 'field', field: `ind.${IND_NUM}`, op: 'lte', value: 10 },
        { kind: 'field', field: `ind.${IND_NUM}`, op: 'gt', value: 1 },
        { kind: 'field', field: `ind.${IND_NUM}`, op: 'lt', value: 20 },
        { kind: 'field', field: `ind.${IND_BOOL}`, op: 'eq', value: true },
        { kind: 'field', field: `ind.${IND_TEXT}`, op: 'in_any', value: ['a', 'b'] },
        { kind: 'field', field: `ind.${IND_TEXT}`, op: 'contains', value: 'этап' },
        { kind: 'field', field: `ind.${IND_TEXT}`, op: 'ne', value: 'отменено' },
        { kind: 'field', field: `ind.${IND_TEXT}`, op: 'filled' },
        { kind: 'field', field: `ind.${IND_TEXT}`, op: 'not_filled' },
        {
          kind: 'field',
          field: `ind.${IND_MONEY}`,
          op: 'gte',
          value: { amount: 100, currencyId: IND_NUM },
        },
      ],
      ctx,
      stages,
    );
    expect(filter.sql).toContain('@>');
    expect(filter.sql).toContain('>=');
    expect(filter.sql).toContain('ILIKE');
    expect(fieldSql(`ind.${IND_MONEY}`, ctx).cast).toBe('numeric');
  });

  it('скрытый показатель в сохранённом фильтре сворачивается в false (без утечки)', () => {
    const ctx = makeCtx();
    const sql = filterSql(
      [{ kind: 'field', field: `ind.${IND_HIDDEN}`, op: 'filled' }],
      ctx,
      buildStageFlagIndex([]),
    );
    expect(sql.sql).toBe('false');
  });
});
