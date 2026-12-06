import { describe, expect, it } from 'vitest';
import type { FormulaNode } from '@nodus/contracts';

import { evaluate } from './evaluate.js';
import { inferType } from './infer-type.js';
import { extractDeps } from './deps.js';
import type { FormulaRecord, FormulaResolver, FormulaRegistryMeta } from './types.js';

const REG_ID = '00000000-0000-4000-8000-000000000099';

function makeRecord(values: Record<number, number | string | null>): FormulaRecord {
  return {
    value: (n) => values[n],
  };
}

describe('registry_lookup (ВПР по реестру, #636)', () => {
  const meta: FormulaRegistryMeta = {
    byNumber: new Map([
      [1, { number: 1, type: 'text' }],
      [2, { number: 2, type: 'number' }],
      [3, { number: 3, type: 'number' }],
      [4, { number: 4, type: 'number' }],
    ]),
  };

  it('находит значение по точному совпадению (регистронезависимо, последняя строка)', () => {
    const ast: FormulaNode = {
      kind: 'registry_lookup',
      registryId: REG_ID,
      mode: 'exact',
      lookup: { kind: 'field', source: { kind: 'self' }, number: 1 },
      matchAttr: 1,
      returnAttr: 4,
    };
    const resolver: FormulaResolver = {
      single: () => makeRecord({ 1: 'ов' }),
      select: () => [],
      selectRegistry: () => [
        makeRecord({ 1: 'ОВ', 4: 10 }),
        makeRecord({ 1: 'КЖ', 4: 20 }),
        makeRecord({ 1: 'ОВ', 4: 15 }),
      ],
    };

    expect(inferType(ast, meta)).toEqual({ type: 'number', issues: [] });
    expect(extractDeps(ast)).toContainEqual({
      kind: 'registry_lookup',
      registryId: REG_ID,
      registryScope: 'all',
      number: 4,
    });
    expect(evaluate(ast, resolver)).toEqual({ value: 15, error: null });
  });

  it('находит значение по интервалу с нижней и верхней границей и по порогу <= ключа', () => {
    const intervalWithUpper: FormulaNode = {
      kind: 'registry_lookup',
      registryId: REG_ID,
      mode: 'interval',
      lookup: { kind: 'literal', value: 75 },
      matchAttr: 2,
      upperAttr: 3,
      returnAttr: 4,
    };
    const rows = [
      makeRecord({ 2: 0, 3: 50, 4: 1.1 }),
      makeRecord({ 2: 51, 3: 100, 4: 1.25 }),
      makeRecord({ 2: 101, 3: 500, 4: 1.5 }),
    ];
    const resolver: FormulaResolver = {
      single: () => null,
      select: () => [],
      selectRegistry: () => rows,
    };
    expect(evaluate(intervalWithUpper, resolver)).toEqual({ value: 1.25, error: null });

    const thresholdOnly: FormulaNode = {
      kind: 'registry_lookup',
      registryId: REG_ID,
      mode: 'interval',
      lookup: { kind: 'literal', value: 120 },
      matchAttr: 2,
      returnAttr: 4,
    };
    expect(evaluate(thresholdOnly, resolver)).toEqual({ value: 1.5, error: null });
  });

  it('возвращает null без ошибки, если совпадение не найдено', () => {
    const ast: FormulaNode = {
      kind: 'registry_lookup',
      registryId: REG_ID,
      mode: 'exact',
      lookup: { kind: 'literal', value: 'НЕТ' },
      matchAttr: 1,
      returnAttr: 4,
    };
    const resolver: FormulaResolver = {
      single: () => null,
      select: () => [],
      selectRegistry: () => [makeRecord({ 1: 'ДА', 4: 10 })],
    };
    expect(evaluate(ast, resolver)).toEqual({ value: null, error: null });
  });

  it('покрывает граничные случаи ВПР: пустой ключ, отсутствие selectRegistry, деньги, ISO-даты и промах интервала', () => {
    const emptyKeyAst: FormulaNode = {
      kind: 'registry_lookup',
      registryId: REG_ID,
      mode: 'exact',
      lookup: { kind: 'field', source: { kind: 'self' }, number: 1 },
      matchAttr: 1,
      returnAttr: 4,
    };
    const noSelectResolver: FormulaResolver = {
      single: () => makeRecord({ 1: null }),
      select: () => [],
    };
    expect(evaluate(emptyKeyAst, noSelectResolver)).toEqual({ value: null, error: null });

    const presentKeyNoSelect: FormulaResolver = {
      single: () => makeRecord({ 1: 'A' }),
      select: () => [],
    };
    expect(evaluate(emptyKeyAst, presentKeyNoSelect)).toEqual({ value: null, error: null });

    // Точное совпадение с деньгами, булевыми значениями и отсутствующей колонкой возврата.
    const moneyAndBoolResolver: FormulaResolver = {
      single: () => ({
        value: (n) => (n === 1 ? { amount: 100, currencyId: 'BYN' } : n === 2 ? true : undefined),
      }),
      select: () => [],
      selectRegistry: () => [
        { value: (n) => (n === 1 ? null : n === 2 ? false : 1) },
        {
          value: (n) => (n === 1 ? { amount: 100, currencyId: 'BYN' } : n === 2 ? true : undefined),
        },
      ],
    };
    expect(evaluate(emptyKeyAst, moneyAndBoolResolver)).toEqual({ value: null, error: null });
    expect(
      evaluate(
        {
          kind: 'registry_lookup',
          registryId: REG_ID,
          mode: 'exact',
          lookup: { kind: 'field', source: { kind: 'self' }, number: 2 },
          matchAttr: 2,
          returnAttr: 2,
        },
        moneyAndBoolResolver,
      ),
    ).toEqual({ value: true, error: null });

    // Интервальный поиск по ISO-датам (строки), несовместимые типы и промах.
    const dateResolver: FormulaResolver = {
      single: () => null,
      select: () => [],
      selectRegistry: () => [
        makeRecord({ 1: '2026-01-01', 2: '2026-06-30', 4: 10 }),
        makeRecord({ 1: '2026-07-01', 2: '2026-12-31', 4: 20 }),
        makeRecord({ 1: null, 2: null, 4: 30 }),
      ],
    };
    expect(
      evaluate(
        {
          kind: 'registry_lookup',
          registryId: REG_ID,
          mode: 'interval',
          lookup: { kind: 'literal', value: '2026-08-15' },
          matchAttr: 1,
          upperAttr: 2,
          returnAttr: 4,
          scope: 'project',
        },
        dateResolver,
      ),
    ).toEqual({ value: 20, error: null });
    expect(
      evaluate(
        {
          kind: 'registry_lookup',
          registryId: REG_ID,
          mode: 'interval',
          lookup: { kind: 'literal', value: '2025-01-01' },
          matchAttr: 1,
          upperAttr: 2,
          returnAttr: 4,
        },
        dateResolver,
      ),
    ).toEqual({ value: null, error: null });
    expect(
      evaluate(
        {
          kind: 'registry_lookup',
          registryId: REG_ID,
          mode: 'interval',
          lookup: { kind: 'literal', value: '2025-01-01' },
          matchAttr: 1,
          returnAttr: 4,
        },
        dateResolver,
      ),
    ).toEqual({ value: null, error: null });
  });

  it('диагностирует удалённые matchAttr, upperAttr и returnAttr в inferType', () => {
    const brokenAst: FormulaNode = {
      kind: 'registry_lookup',
      registryId: REG_ID,
      mode: 'interval',
      lookup: { kind: 'literal', value: 10 },
      matchAttr: 991,
      upperAttr: 992,
      returnAttr: 993,
    };
    const inferred = inferType(brokenAst, meta);
    expect(inferred.type).toBeNull();
    expect(inferred.issues.map((i) => i.code)).toEqual([
      'attribute_deleted',
      'attribute_deleted',
      'attribute_deleted',
    ]);
  });

  it('не смешивает разные валюты MoneyValue, поддерживает открытый верхний интервал и ВПР в фильтре агрегата (BIZ-11)', () => {
    // 1. Разные валюты (BYN vs USD) не должны совпадать ни в exact, ни в interval.
    const currencyResolver: FormulaResolver = {
      single: () => ({
        value: (n) => (n === 1 ? { amount: 100, currencyId: 'USD' } : undefined),
      }),
      select: () => [],
      selectRegistry: () => [
        { value: (n) => (n === 1 ? { amount: 100, currencyId: 'BYN' } : n === 4 ? 10 : undefined) },
        { value: (n) => (n === 1 ? { amount: 100, currencyId: 'USD' } : n === 4 ? 20 : undefined) },
      ],
    };
    const exactMoneyAst: FormulaNode = {
      kind: 'registry_lookup',
      registryId: REG_ID,
      mode: 'exact',
      lookup: { kind: 'field', source: { kind: 'self' }, number: 1 },
      matchAttr: 1,
      returnAttr: 4,
    };
    expect(evaluate(exactMoneyAst, currencyResolver)).toEqual({ value: 20, error: null });

    const onlyBynResolver: FormulaResolver = {
      single: () => ({
        value: (n) => (n === 1 ? { amount: 100, currencyId: 'USD' } : undefined),
      }),
      select: () => [],
      selectRegistry: () => [
        { value: (n) => (n === 1 ? { amount: 50, currencyId: 'BYN' } : n === 4 ? 10 : undefined) },
      ],
    };
    const intervalMoneyAst: FormulaNode = {
      kind: 'registry_lookup',
      registryId: REG_ID,
      mode: 'interval',
      lookup: { kind: 'field', source: { kind: 'self' }, number: 1 },
      matchAttr: 1,
      returnAttr: 4,
    };
    expect(evaluate(intervalMoneyAst, onlyBynResolver)).toEqual({ value: null, error: null });

    // 2. Пустая верхняя граница (null) трактуется как «от X и выше» (+∞).
    const openTopResolver: FormulaResolver = {
      single: () => null,
      select: () => [],
      selectRegistry: () => [
        makeRecord({ 2: 0, 3: 100, 4: 1.0 }),
        makeRecord({ 2: 101, 3: null, 4: 1.5 }),
      ],
    };
    const openTopAst: FormulaNode = {
      kind: 'registry_lookup',
      registryId: REG_ID,
      mode: 'interval',
      lookup: { kind: 'literal', value: 999 },
      matchAttr: 2,
      upperAttr: 3,
      returnAttr: 4,
    };
    expect(evaluate(openTopAst, openTopResolver)).toEqual({ value: 1.5, error: null });

    // 3. ВПР внутри фильтра агрегата (withSelf должен пробрасывать selectRegistry).
    const aggregateWithLookupAst: FormulaNode = {
      kind: 'aggregate',
      fn: 'count',
      from: { kind: 'related', selector: { kind: 'subtasks' } },
      filter: {
        kind: 'op',
        op: 'eq',
        args: [
          {
            kind: 'registry_lookup',
            registryId: REG_ID,
            mode: 'exact',
            lookup: { kind: 'field', source: { kind: 'self' }, number: 1 },
            matchAttr: 1,
            returnAttr: 4,
          },
          { kind: 'literal', value: 1 },
        ],
      },
    };
    const aggResolver: FormulaResolver = {
      single: () => null,
      select: () => [makeRecord({ 1: 'ДА' }), makeRecord({ 1: 'НЕТ' })],
      selectRegistry: () => [makeRecord({ 1: 'ДА', 4: 1 }), makeRecord({ 1: 'НЕТ', 4: 0 })],
    };
    expect(evaluate(aggregateWithLookupAst, aggResolver)).toEqual({ value: 1, error: null });
  });
});
