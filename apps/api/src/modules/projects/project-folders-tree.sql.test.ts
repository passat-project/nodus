import { describe, expect, it } from 'vitest';
import { ancestorFieldKey } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import type { ListSqlContext } from '../../core/lists/list-ext-sql.js';
import {
  folderGroupOrderSql,
  projectTreeCteSql,
  resolveFolderSortSpecs,
  resolvedKeysetAfterSql,
} from './project-folders-tree.sql.js';

/** Строка SQL из фрагмента — для читаемых ассертов (параметры — `?`). */
function textOf(sql: Prisma.Sql): string {
  return sql.strings.join('?');
}

const PROJ_ID = '11111111-1111-4111-8111-111111111111';
const BUILDING_KIND = '22222222-2222-4222-8222-222222222222';

function folderCtx(): ListSqlContext {
  return {
    entity: 'folder',
    defs: new Map(),
    systemExpr: { name: { expr: Prisma.sql`n.name`, cast: 'text' } },
    cfColumn: Prisma.sql`n.custom_fields`,
    idExpr: Prisma.sql`n.id`,
    systemPredicates: { typeId: Prisma.sql`n.kind_id` },
    ancestorColumn: Prisma.sql`t.ancestor_map`,
    ancestorKindIds: new Set([BUILDING_KIND]),
  };
}

describe('project-folders-tree.sql (#469): порядок base62 fractional-index и COLLATE "C"', () => {
  it('CTE, сортировка по предку, группы и keyset используют разделитель "-" и COLLATE "C"', () => {
    const cte = textOf(projectTreeCteSql(PROJ_ID));
    expect(cte).toContain("'-'");
    expect(cte).not.toContain("':'");
    expect(cte).toContain('COLLATE "C"');

    const ctx = folderCtx();
    const specs = resolveFolderSortSpecs(
      [{ field: ancestorFieldKey(BUILDING_KIND), dir: 'asc' }],
      ctx,
      true,
    );
    expect(specs).toHaveLength(2);
    expect(specs.every((s) => s.cCollate === true)).toBe(true);
    expect(textOf(specs[0]!.field.expr)).toContain('COLLATE "C"');
    expect(textOf(specs[1]!.field.expr)).toContain('COLLATE "C"');
    expect(
      textOf(folderGroupOrderSql(ancestorFieldKey(BUILDING_KIND), ctx.ancestorColumn!)),
    ).toContain('COLLATE "C"');
    const ks = textOf(resolvedKeysetAfterSql(['a0-1', 'a0-1/a1-2'], PROJ_ID, specs, ctx.idExpr));
    expect(ks).toContain('COLLATE "C"');

    // Байтовый порядок base62 с разделителем '-' (ASCII 45 < '/' 47 < '0' 48): 'Zz' < 'a0' < 'a05' < 'a1'.
    const keys = ['a1-id', 'a05-id', 'Zz-id', 'a0-id'].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    expect(keys).toEqual(['Zz-id', 'a0-id', 'a05-id', 'a1-id']);
  });
});
