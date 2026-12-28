import { describe, expect, it } from 'vitest';

import { Prisma } from '../../generated/prisma/client.js';
import {
  buildSmartSearchPrismaAnd,
  buildSmartSearchSql,
  parseTaskNumberQuery,
} from './smart-search-sql.js';

describe('единый SQL-хелпер умного поиска списков (#1964)', () => {
  it('строит AND по словам, нормализует ё→е, экранирует LIKE и поддерживает compact-колонки', () => {
    const sql = buildSmartSearchSql('5023 Семёнов 50%_1', [
      { expr: Prisma.sql`p.name` },
      { expr: Prisma.sql`p.code`, compact: true },
    ]);

    expect(sql.sql).toContain("replace(lower(COALESCE(p.name, '')), 'ё', 'е') LIKE");
    expect(sql.sql).toContain("ESCAPE '\\'");
    expect(sql.sql).toContain("regexp_replace(replace(lower(COALESCE(p.code, '')), 'ё', 'е')");
    expect(sql.sql).toContain(' AND ');
    expect(sql.values).toContain('%5023%');
    expect(sql.values).toContain('%семенов%');
    expect(sql.values).toContain('%50\\%\\_1%');
    expect(sql.values).toContain('%501%');
  });

  it('игнорирует одиночный разделитель вроде тире при наличии буквенно-цифровых токенов', () => {
    const sql = buildSmartSearchSql('08-25 — Западный', [
      { expr: Prisma.sql`p.name`, compact: true },
    ]);
    expect(sql.values).toContain('%08-25%');
    expect(sql.values).toContain('%0825%');
    expect(sql.values).toContain('%западный%');
    expect(sql.values).not.toContain('%—%');
  });

  it('поддерживает extraTokenPredicate и extraWholeQueryPredicate', () => {
    const sql = buildSmartSearchSql('акт', [{ expr: Prisma.sql`l.subject` }], {
      extraTokenPredicate: (t) => Prisma.sql`l.reg_number LIKE ${`%${t.raw}%`}`,
      extraWholeQueryPredicate: Prisma.sql`l.counterparty_id = ANY(ARRAY[]::uuid[])`,
    });
    expect(sql.sql).toContain('l.reg_number LIKE');
    expect(sql.sql).toContain('OR (l.counterparty_id = ANY');
  });

  it('buildSmartSearchPrismaAnd сохраняет исходный регистр и ё с экранированием, а parseTaskNumberQuery валидирует INT4', () => {
    const conds = buildSmartSearchPrismaAnd('Иван 100%_Семёнов — ПП', (escaped) => ({
      displayName: { contains: escaped, mode: 'insensitive' as const },
    }));
    expect(conds).toEqual([
      { displayName: { contains: 'Иван', mode: 'insensitive' } },
      { displayName: { contains: '100\\%\\_Семёнов', mode: 'insensitive' } },
      { displayName: { contains: 'ПП', mode: 'insensitive' } },
    ]);

    expect(parseTaskNumberQuery('ПП-123')).toBe(123);
    expect(parseTaskNumberQuery('пп 42')).toBe(42);
    expect(parseTaskNumberQuery('999')).toBe(999);
    expect(parseTaskNumberQuery('999999999999')).toBeNull();
    expect(parseTaskNumberQuery('смета')).toBeNull();
  });
});
