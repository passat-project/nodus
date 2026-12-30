import { describe, expect, it, vi } from 'vitest';

import { Prisma } from '../../generated/prisma/client.js';
import {
  currencyAggColumnSql,
  currencyCodeSql,
  extractCurrencyIds,
  isMoneyAggregation,
  resolveBiCurrencySummary,
} from './bi-query-currency.js';

const UUID_BYN = '11111111-1111-4111-8111-111111111111';
const UUID_USD = '22222222-2222-4222-8222-222222222222';

/** Unit-тесты контроля и резолва валют в BI-виджетах (#2040). */
describe('bi-query-currency (#2040)', () => {
  it('isMoneyAggregation срабатывает только на числовых агрегациях с currencyExpr', () => {
    const expr = Prisma.sql`t."curr"`;
    expect(isMoneyAggregation('sum', expr)).toBe(true);
    expect(isMoneyAggregation('avg', expr)).toBe(true);
    expect(isMoneyAggregation('min', expr)).toBe(true);
    expect(isMoneyAggregation('max', expr)).toBe(true);
    expect(isMoneyAggregation('count', expr)).toBe(false);
    expect(isMoneyAggregation('filled', expr)).toBe(false);
    expect(isMoneyAggregation('share_pct', expr)).toBe(false);
    expect(isMoneyAggregation('sum', undefined)).toBe(false);
  });

  it('currencyCodeSql и currencyAggColumnSql формируют корректные SQL-фрагменты', () => {
    const expr = Prisma.sql`(t."custom_fields" -> 'f1' ->> 'currencyId')`;
    expect(currencyCodeSql(expr).sql).toContain('FROM "dictionary_items"');
    expect(currencyAggColumnSql(expr, '_currencies_0').sql).toContain('ARRAY_AGG(DISTINCT');
    expect(currencyAggColumnSql(expr, '_currencies_0').sql).toContain('"_currencies_0"');
  });

  it('extractCurrencyIds разбирает массивы и текстовые массивы PostgreSQL без пустых элементов', () => {
    expect(
      extractCurrencyIds([
        { _currencies_0: ['BYN', '  '], _currencies_1: null, other: ['IGNORED'] },
        { _currencies: '{"USD",NULL,"EUR"}' },
        { _currencies: 'RUB' },
      ]),
    ).toEqual(['BYN', 'USD', 'EUR', 'RUB']);
  });

  it('resolveBiCurrencySummary различает 0 валют, 1 строковый код, 1 UUID и смешение валют', async () => {
    const queryRaw = vi.fn().mockResolvedValue([{ code: 'BYN' }]);
    const tx = { $queryRaw: queryRaw } as never;

    expect(await resolveBiCurrencySummary(tx, [])).toEqual({});
    expect(await resolveBiCurrencySummary(tx, ['BYN', 'BYN'])).toEqual({ unit: 'BYN' });
    expect(queryRaw).not.toHaveBeenCalled();

    expect(await resolveBiCurrencySummary(tx, [UUID_BYN, UUID_USD])).toEqual({
      warning: 'mixed_currencies',
    });
    expect(queryRaw).not.toHaveBeenCalled();

    expect(await resolveBiCurrencySummary(tx, [UUID_BYN])).toEqual({ unit: 'BYN' });
    expect(queryRaw).toHaveBeenCalledTimes(1);

    queryRaw.mockResolvedValueOnce([]);
    expect(await resolveBiCurrencySummary(tx, [UUID_USD])).toEqual({});
  });
});
