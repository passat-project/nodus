import { describe, expect, it } from 'vitest';

import { Prisma } from '../../generated/prisma/client.js';
import { EMPTY_RESOLVED_ACTORS } from '../ports/filter-actor-resolver.port.js';
import { dynamicFieldRuleSql, type CfFilterSqlContext } from './filter-tree-cf-sql.js';

/** Строковое представление Prisma.Sql с плейсхолдерами `?`. */
function sqlText(sql: Prisma.Sql | null): string {
  expect(sql).not.toBeNull();
  return sql!.strings.join('?');
}

const PROJ_FIELD = '00000000-0000-4000-8000-000000000001';
const SECRET_ID = '00000000-0000-4000-8000-000000000099';
const OPEN_ID = '00000000-0000-4000-8000-000000000011';

function makeCtx(multiple: boolean, hiddenProjectIds: readonly string[] = []): CfFilterSqlContext {
  return {
    cfColumn: Prisma.sql`t.custom_fields`,
    defs: new Map([
      [
        PROJ_FIELD,
        { id: PROJ_FIELD, type: 'project', settings: multiple ? { multiple: true } : {} },
      ],
    ]),
    ...(hiddenProjectIds.length > 0 ? { hiddenProjectIds } : {}),
  };
}

describe('filter-tree-cf-sql: маскировка секретных проектов и GIN-оператор (#1748/#1749)', () => {
  it('маскирует скрытый проект при eq/in и empty — без оракула существования', () => {
    const ctx = makeCtx(true, [SECRET_ID]);
    const eqHidden = dynamicFieldRuleSql(
      { kind: 'rule', field: `cf.${PROJ_FIELD}`, op: 'eq', value: SECRET_ID },
      ctx,
      EMPTY_RESOLVED_ACTORS,
      new Date(),
      false,
    );
    expect(sqlText(eqHidden)).toBe('false');

    const emptyHidden = dynamicFieldRuleSql(
      { kind: 'rule', field: `cf.${PROJ_FIELD}`, op: 'empty' },
      ctx,
      EMPTY_RESOLVED_ACTORS,
      new Date(),
      false,
    );
    expect(sqlText(emptyHidden)).toContain('WHERE NOT (elem = ANY(?::text[]))');
    expect(sqlText(emptyHidden)).toContain('NOT ((t.custom_fields ->> ?) = ANY(?::text[]))');
  });

  it('запрещает contains, not_contains, between и порядковые сравнения (gt/gte/lt/lte) для UUID-ссылочного поля project', () => {
    const ctx = makeCtx(false, [SECRET_ID]);
    for (const op of ['contains', 'not_contains', 'gt', 'gte', 'lt', 'lte'] as const) {
      expect(() =>
        dynamicFieldRuleSql(
          { kind: 'rule', field: `cf.${PROJ_FIELD}`, op, value: SECRET_ID },
          ctx,
          EMPTY_RESOLVED_ACTORS,
          new Date(),
          false,
        ),
      ).toThrow(/not applicable/i);
    }
    expect(() =>
      dynamicFieldRuleSql(
        {
          kind: 'rule',
          field: `cf.${PROJ_FIELD}`,
          op: 'between',
          value: {
            from: '00000000-0000-0000-0000-000000000000',
            to: 'ffffffff-ffff-ffff-ffff-ffffffffffff',
          },
        },
        ctx,
        EMPTY_RESOLVED_ACTORS,
        new Date(),
        false,
      ),
    ).toThrow(/not applicable/i);
  });

  it('использует GIN-дружественный @> для ≤ 16 ID и безопасный CASE WHEN jsonb_typeof для > 16 ID', () => {
    const ctx = makeCtx(true);
    const small = dynamicFieldRuleSql(
      { kind: 'rule', field: `cf.${PROJ_FIELD}`, op: 'in', value: [OPEN_ID] },
      ctx,
      EMPTY_RESOLVED_ACTORS,
      new Date(),
      false,
    );
    expect(sqlText(small)).toContain('@> ?::jsonb');

    const manyIds = Array.from(
      { length: 20 },
      (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
    );
    const large = dynamicFieldRuleSql(
      { kind: 'rule', field: `cf.${PROJ_FIELD}`, op: 'in', value: manyIds },
      ctx,
      EMPTY_RESOLVED_ACTORS,
      new Date(),
      false,
    );
    expect(sqlText(large)).toContain('jsonb_typeof');
    expect(sqlText(large)).toContain('jsonb_array_elements_text');
  });
});
