import { describe, expect, it } from 'vitest';
import { ancestorFieldKey } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { ancestorSortExprSql } from './list-ancestor-sql.js';
import {
  assertListField,
  buildStageFlagIndex,
  predicateSql,
  totalSelectSql,
  type ListSqlContext,
} from './list-ext-sql.js';

/** Строка SQL из фрагмента — для читаемых ассертов (параметры — `?`). */
function textOf(sql: Prisma.Sql): string {
  return sql.strings.join('?');
}

const BUILDING_KIND = '11111111-1111-4111-8111-111111111111';
const OTHER_KIND = '22222222-2222-4222-8222-222222222222';
const BUILDING_NODE = '33333333-3333-4333-8333-333333333333';
const IND_ISSUED = '44444444-4444-4444-8444-444444444444';
const NO_STAGES = buildStageFlagIndex([]);

function folderCtx(): ListSqlContext {
  return {
    entity: 'folder',
    defs: new Map(),
    systemExpr: {
      name: { expr: Prisma.sql`n.name`, cast: 'text' },
      kind: { expr: Prisma.sql`n.kind_id`, cast: 'text' },
      createdAt: { expr: Prisma.sql`n.created_at`, cast: 'timestamptz' },
    },
    cfColumn: Prisma.sql`n.custom_fields`,
    idExpr: Prisma.sql`n.id`,
    systemPredicates: { typeId: Prisma.sql`n.kind_id` },
    indicatorColumn: Prisma.sql`n.indicator_values`,
    indicatorDefs: new Map([[IND_ISSUED, { id: IND_ISSUED, valueKind: 'text' }]]),
    ancestorColumn: Prisma.sql`t.ancestor_map`,
    ancestorKindIds: new Set([BUILDING_KIND]),
  };
}

describe('list-ancestor-sql + total.fn=filled (#469)', () => {
  it('assertListField: допускает живой ancestor.<kindId> и отклоняет чужой/вне folder', () => {
    const ctx = folderCtx();
    expect(() => assertListField(ancestorFieldKey(BUILDING_KIND), ctx)).not.toThrow();
    expect(() => assertListField(ancestorFieldKey(OTHER_KIND), ctx)).toThrowError(
      /not applicable/i,
    );
    const taskCtx: ListSqlContext = { ...ctx, entity: 'task', ancestorColumn: undefined };
    expect(() => assertListField(ancestorFieldKey(BUILDING_KIND), taskCtx)).toThrowError(
      /not applicable/i,
    );
  });

  it('предикаты ancestor.<kindId>: eq, ne, in_any, filled, not_filled параметризованы', () => {
    const ctx = folderCtx();
    const field = ancestorFieldKey(BUILDING_KIND);

    const eq = predicateSql(
      { kind: 'field', field, op: 'eq', value: BUILDING_NODE },
      ctx,
      NO_STAGES,
    );
    expect(textOf(eq)).toContain('->>');
    expect(eq.values).toContain(BUILDING_KIND);
    expect(eq.values).toContain(BUILDING_NODE);

    const ne = predicateSql(
      { kind: 'field', field, op: 'ne', value: BUILDING_NODE },
      ctx,
      NO_STAGES,
    );
    expect(textOf(ne)).toContain('NOT');
    expect(ne.values).toContain(BUILDING_NODE);

    const inAny = predicateSql(
      { kind: 'field', field, op: 'in_any', value: [BUILDING_NODE] },
      ctx,
      NO_STAGES,
    );
    expect(textOf(inAny)).toContain('IN (?::text)');

    const filled = predicateSql({ kind: 'field', field, op: 'filled' }, ctx, NO_STAGES);
    expect(textOf(filled)).toContain('IS NOT NULL');

    const notFilled = predicateSql({ kind: 'field', field, op: 'not_filled' }, ctx, NO_STAGES);
    expect(textOf(notFilled)).toContain('NOT');
    expect(textOf(notFilled)).toContain('IS NOT NULL');
  });

  it('отклоняет невалидный UUID в eq/in_any и неподдерживаемый оператор', () => {
    const ctx = folderCtx();
    const field = ancestorFieldKey(BUILDING_KIND);
    expect(() =>
      predicateSql({ kind: 'field', field, op: 'eq', value: 'not-a-uuid' }, ctx, NO_STAGES),
    ).toThrowError(/not applicable/i);
    expect(() =>
      predicateSql({ kind: 'field', field, op: 'contains', value: 'x' }, ctx, NO_STAGES),
    ).toThrowError(/not applicable/i);
  });

  it('totalSelectSql поддерживает fn = filled для ind.*, ancestor.* и системных полей', () => {
    const ctx = folderCtx();
    const sqlInd = totalSelectSql({ fn: 'filled', field: `ind.${IND_ISSUED}` }, ctx);
    expect(textOf(sqlInd)).toContain('count(*) FILTER');
    expect(sqlInd.values).toContain(IND_ISSUED);

    const sqlAnc = totalSelectSql({ fn: 'filled', field: ancestorFieldKey(BUILDING_KIND) }, ctx);
    expect(textOf(sqlAnc)).toContain('count(*) FILTER');
    expect(sqlAnc.values).toContain(BUILDING_KIND);

    // Системное UUID-поле (`kind`): явный `::text` перед `btrim`, чтобы избежать 500 `btrim(uuid)`.
    const sqlKind = totalSelectSql({ fn: 'filled', field: 'kind' }, ctx);
    expect(textOf(sqlKind)).toContain('::text');
    expect(textOf(sqlKind)).toContain('btrim');
    expect(textOf(ancestorSortExprSql(ctx.ancestorColumn!, BUILDING_KIND))).toContain(
      'COLLATE "C"',
    );
  });
});
