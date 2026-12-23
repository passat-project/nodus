import { describe, expect, it } from 'vitest';

import { Prisma } from '../../generated/prisma/client.js';
import {
  safeIsoDateExpr,
  safeIsoTimestampInTzExpr,
  safeIsoTimestamptzExpr,
} from './bi-query-date-sql.js';
import { resolveBiField, type BiEntitySqlSpec } from './bi-query-sql.js';

/** Unit-тесты безопасных SQL-кастов дат и поля `currencyId` в BI-запросах. */
describe('bi-query-date-sql & currencyId', () => {
  it('safeIsoDateExpr и safeIsoTimestamptzExpr содержат проверку високосного года для 29 февраля', () => {
    const col = Prisma.sql`(rr."custom_fields" -> 'f1' #>> '{}')`;
    const dateSql = safeIsoDateExpr(col).sql;
    const tsSql = safeIsoTimestamptzExpr(col).sql;
    const tzSql = safeIsoTimestampInTzExpr(col, 'Europe/Minsk').sql;

    expect(dateSql).toContain('::date');
    expect(dateSql).toContain('% 4 = 0');
    expect(dateSql).toContain('% 400 = 0');
    expect(tsSql).toContain('::timestamptz');
    expect(tzSql).toContain('AT TIME ZONE');
  });

  it('resolveBiField читает currencyId (не currency) для денежного кастомного поля', () => {
    const cfId = '00000000-0000-4000-8000-000000000901';
    const spec: BiEntitySqlSpec = {
      entity: 'registry_rows',
      label: 'Строки',
      fromSql: Prisma.sql`"registry_rows" rr`,
      idExpr: Prisma.sql`rr."id"`,
      titleExpr: Prisma.sql`rr."id"::text`,
      drilldownEntityKind: 'registry_row',
      columns: {},
      cfColumn: Prisma.sql`rr."custom_fields"`,
      cfDefs: new Map([[cfId, { id: cfId, name: 'Сумма', type: 'money' }]]),
      hiddenProjectIds: [],
    };
    const resolved = resolveBiField(`cf.${cfId}`, spec);
    expect(resolved.currencyExpr?.sql).toContain("'currencyId'");
    expect(resolved.currencyExpr?.sql).not.toContain("'currency'");
  });
});
