import { describe, expect, it } from 'vitest';
import { ErrorCode, type BiBuilderQuery } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { resolvePeriodDateField } from './bi-query-context-filters.js';
import { buildUnnestSql } from './bi-query-drilldown.js';
import { buildBiFilterClausesSql, isPgTimeoutError } from './bi-query-filters.js';
import { resolveBiField, type BiEntitySqlSpec } from './bi-query-sql.js';

const CF_MULTI_A = '11111111-1111-4111-8111-111111111101';
const CF_MULTI_B = '11111111-1111-4111-8111-111111111102';
const CF_MONEY = '11111111-1111-4111-8111-111111111103';
const IND_DATE = '22222222-2222-4222-8222-222222222201';
const IND_MONEY = '22222222-2222-4222-8222-222222222202';

const SPEC: BiEntitySqlSpec = {
  entity: 'folders',
  label: 'Папки',
  fromSql: Prisma.sql`"project_nodes" n`,
  idExpr: Prisma.sql`n."id"`,
  titleExpr: Prisma.sql`n."name"`,
  dateExpr: Prisma.sql`n."created_at"`,
  drilldownEntityKind: 'project',
  columns: {},
  cfColumn: Prisma.sql`n."custom_fields"`,
  cfDefs: new Map([
    [CF_MULTI_A, { id: CF_MULTI_A, name: 'Теги А', type: 'enum', settings: { multiple: true } }],
    [CF_MULTI_B, { id: CF_MULTI_B, name: 'Теги Б', type: 'enum', settings: { multiple: true } }],
    [CF_MONEY, { id: CF_MONEY, name: 'Бюджет', type: 'money' }],
  ]),
  indicatorColumn: Prisma.sql`n."indicator_values"`,
  indicatorDefs: new Map([
    [IND_DATE, { id: IND_DATE, name: 'Дата выпуска', kind: 'date' }],
    [IND_MONEY, { id: IND_MONEY, name: 'Сумма по разделу', kind: 'number' }],
  ]),
};

/** Регрессионные тесты BI-движка: multienum-лимит, ind.* date/money, MoneyValue и P2028. */
describe('BI-движок: устойчивость, ind.*, MoneyValue и распознавание таймаутов', () => {
  it('buildUnnestSql отклоняет одновременное разворачивание двух разных multienum-полей (422)', () => {
    const fA = resolveBiField(`cf.${CF_MULTI_A}`, SPEC);
    const fB = resolveBiField(`cf.${CF_MULTI_B}`, SPEC);
    expect(buildUnnestSql([fA, fA]).sql).toContain('CROSS JOIN LATERAL');
    expect(() => buildUnnestSql([fA, fB])).toThrowError(
      expect.objectContaining({ code: ErrorCode.REPORT_QUERY_FIELD_INVALID, httpStatus: 422 }),
    );
  });

  it('resolvePeriodDateField безопасно приводит ind.<uuid> типа date к timestamptz с поясом компании', () => {
    const bq: BiBuilderQuery = {
      entity: 'folders',
      dateField: `ind.${IND_DATE}`,
      measures: [{ fn: 'count' }],
      where: [],
      sortBy: 'value_desc',
      limit: 10,
    };
    const resolved = resolvePeriodDateField(bq, SPEC);
    expect(resolved).not.toBeNull();
    expect(resolved?.isDateOnlyCf).toBe(false);
    expect(resolved?.expr.sql).toContain('AT TIME ZONE');
    expect(resolved?.expr.sql).toContain('::timestamptz');
  });

  it('resolveBiField для ind.* (number) и buildBiFilterClausesSql поддерживают денежные объекты { amount, currencyId }', () => {
    const indMoney = resolveBiField(`ind.${IND_MONEY}`, SPEC);
    expect(indMoney.numericExpr?.sql).toContain('jsonb_typeof(');
    expect(indMoney.currencyExpr?.sql).toContain("->> 'currencyId'");

    const clauses = buildBiFilterClausesSql(
      [
        {
          kind: 'field',
          field: `cf.${CF_MONEY}`,
          op: 'eq',
          value: { amount: 500, currencyId: 'BYN' },
        },
        {
          kind: 'field',
          field: `cf.${CF_MONEY}`,
          op: 'ne',
          value: { amount: 100, currencyId: 'USD' },
        },
        {
          kind: 'field',
          field: `ind.${IND_MONEY}`,
          op: 'gte',
          value: { amount: 250, currencyId: 'BYN' },
        },
      ],
      SPEC,
    );
    expect(clauses).toHaveLength(3);
    expect(clauses[0]?.values).toContain(500);
    expect(clauses[0]?.values).toContain('BYN');
    expect(clauses[1]?.sql).toContain('IS NULL OR');
    expect(clauses[1]?.values).toContain('USD');
    expect(clauses[2]?.values).toContain(250);
    expect(clauses[2]?.values).toContain('BYN');
  });

  it('isPgTimeoutError распознаёт P2028 и вложенный driverAdapterError.cause.originalCode === 57014', () => {
    expect(isPgTimeoutError({ code: 'P2028' })).toBe(true);
    expect(
      isPgTimeoutError({ meta: { driverAdapterError: { cause: { originalCode: '57014' } } } }),
    ).toBe(true);
    expect(isPgTimeoutError({ driverAdapterError: { cause: { originalCode: '57014' } } })).toBe(
      true,
    );
    expect(isPgTimeoutError({ cause: { originalCode: '57014' } })).toBe(true);
    expect(isPgTimeoutError({ code: '23505', message: 'duplicate key' })).toBe(false);
  });
});
