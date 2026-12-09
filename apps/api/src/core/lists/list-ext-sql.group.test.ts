import { afterEach, describe, expect, it, vi } from 'vitest';
import { customFieldKey, indicatorFieldKey } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { groupKeySql, type ListSqlContext } from './list-ext-sql.js';

/** Склеивает шаблон Prisma.Sql в строку с плейсхолдерами `?` для проверок SQL. */
function textOf(sql: Prisma.Sql): string {
  return sql.strings.join('?');
}

/** Базовый SQL-контекст списка задач для тестов ключей группировки. */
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

const DATE_CF_ID = '33333333-3333-4333-8333-333333333333';
const DATETIME_CF_ID = '44444444-4444-4444-8444-444444444444';
const DATETIME_IND_ID = '55555555-5555-4555-8555-555555555555';
const TEXT_IND_ID = '66666666-6666-4666-8666-666666666666';

describe('groupKeySql — день компании для «моментных» полей (#1337)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('timestamptz: ключ — to_char в поясе компании, момент не уходит в ключ', () => {
    vi.stubEnv('COMPANY_TIMEZONE', 'Europe/Minsk');
    const key = groupKeySql('deadline', ctx);
    expect(textOf(key)).toContain('AT TIME ZONE ?');
    expect(textOf(key)).toContain("'YYYY-MM-DD'");
    expect(textOf(key)).not.toContain('HH24');
    expect(key.values).toContain('Europe/Minsk');
  });

  it('уважает другой часовой пояс компании из COMPANY_TIMEZONE', () => {
    vi.stubEnv('COMPANY_TIMEZONE', 'America/New_York');
    const key = groupKeySql('deadline', ctx);
    expect(textOf(key)).toContain('AT TIME ZONE ?');
    expect(key.values).toContain('America/New_York');
  });

  it('атрибут-дата — текстом как есть без AT TIME ZONE', () => {
    const withDef: ListSqlContext = {
      ...ctx,
      defs: new Map([[DATE_CF_ID, { id: DATE_CF_ID, type: 'date', settings: {} }]]),
    };
    const key = groupKeySql(customFieldKey(DATE_CF_ID), withDef);
    expect(textOf(key)).not.toContain('AT TIME ZONE');
  });

  it('атрибут cf.<uuid> типа datetime: regex-гард + to_char в поясе компании', () => {
    vi.stubEnv('COMPANY_TIMEZONE', 'America/New_York');
    const withDef: ListSqlContext = {
      ...ctx,
      defs: new Map([[DATETIME_CF_ID, { id: DATETIME_CF_ID, type: 'datetime', settings: {} }]]),
    };
    const key = groupKeySql(customFieldKey(DATETIME_CF_ID), withDef);
    const sqlText = textOf(key);
    expect(sqlText).toContain('CASE WHEN');
    expect(sqlText).toContain('~ ?');
    expect(sqlText).toContain('::timestamptz) AT TIME ZONE ?');
    expect(sqlText).toContain("'YYYY-MM-DD'");
    expect(sqlText).toContain('ELSE NULL END');
    expect(key.values).toContain('America/New_York');
  });

  it('показатель папки ind.<uuid> типа datetime: regex-гард + to_char, текстовый — без AT TIME ZONE', () => {
    vi.stubEnv('COMPANY_TIMEZONE', 'Europe/Minsk');
    const folderCtx: ListSqlContext = {
      entity: 'folder',
      defs: new Map(),
      systemExpr: { name: { expr: Prisma.sql`n.name`, cast: 'text' } },
      cfColumn: Prisma.sql`n.custom_fields`,
      indicatorColumn: Prisma.sql`n.indicator_values`,
      indicatorDefs: new Map([
        [DATETIME_IND_ID, { id: DATETIME_IND_ID, valueKind: 'datetime' }],
        [TEXT_IND_ID, { id: TEXT_IND_ID, valueKind: 'text' }],
      ]),
      idExpr: Prisma.sql`n.id`,
      systemPredicates: {},
    };

    const dtKey = groupKeySql(indicatorFieldKey(DATETIME_IND_ID), folderCtx);
    const dtSql = textOf(dtKey);
    expect(dtSql).toContain('CASE WHEN');
    expect(dtSql).toContain('~ ?');
    expect(dtSql).toContain('::timestamptz) AT TIME ZONE ?');
    expect(dtSql).toContain("'YYYY-MM-DD'");
    expect(dtKey.values).toContain('Europe/Minsk');

    const textKey = groupKeySql(indicatorFieldKey(TEXT_IND_ID), folderCtx);
    expect(textOf(textKey)).not.toContain('AT TIME ZONE');
  });
});
