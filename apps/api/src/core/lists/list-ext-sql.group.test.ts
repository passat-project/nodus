import { describe, expect, it, vi } from 'vitest';
import { customFieldKey } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { groupKeySql, type ListSqlContext } from './list-ext-sql.js';

function textOf(sql: Prisma.Sql): string {
  return sql.strings.join('?');
}

const UUID = '00000000-0000-4000-8000-0000000000ff';

const ctx: ListSqlContext = {
  entity: 'task',
  defs: new Map(),
  systemExpr: {
    deadline: { expr: Prisma.sql`t.deadline`, cast: 'timestamptz' },
    title: { expr: Prisma.sql`t.title`, cast: 'text' },
  },
  cfColumn: Prisma.sql`t.custom_fields`,
  idExpr: Prisma.sql`t.id`,
  systemPredicates: {},
};

describe('groupKeySql — день компании для «моментных» полей (#1337)', () => {
  it('timestamptz: ключ — to_char в поясе компании, момент не уходит в ключ', () => {
    vi.stubEnv('COMPANY_TIMEZONE', 'Europe/Minsk');
    const key = groupKeySql('deadline', ctx);
    expect(textOf(key)).toContain('AT TIME ZONE ?');
    expect(textOf(key)).toContain("'YYYY-MM-DD'");
    expect(textOf(key)).not.toContain('HH24');
    expect(key.values).toContain('Europe/Minsk');
    vi.unstubAllEnvs();
  });

  it('атрибут-дата — текстом как есть', () => {
    const dateId = '33333333-3333-4333-8333-333333333333';
    const withDef: ListSqlContext = {
      ...ctx,
      defs: new Map([[dateId, { id: dateId, type: 'date', settings: {} }]]),
    };
    const key = groupKeySql(customFieldKey(dateId), withDef);
    expect(textOf(key)).not.toContain('AT TIME ZONE');
  });
});
