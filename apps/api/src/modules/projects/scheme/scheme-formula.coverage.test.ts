import { describe, expect, it } from 'vitest';
import type { FormulaNode } from '@nodus/contracts';

import {
  evalSchemeDescriptionFormula,
  evalSchemeFieldFormula,
  evalSchemeTextFormula,
  type SchemeFormulaContext,
} from './scheme-formula.helpers.js';

/** Базовый контекст вычисления формул схемы проекта. */
function makeCtx(overrides: Partial<SchemeFormulaContext> = {}): SchemeFormulaContext {
  return {
    cardName: 'Карточка по умолчанию',
    folder: {
      name: 'Раздел АР',
      kindId: 'kind-kit',
      values: { 'f-num': '15.5', 'f-money': { amount: 250 }, 'f-list': ['opt-1', 'opt-2'] },
    },
    ancestors: [{ name: 'Корпус 2', kindId: 'kind-bld', values: { 'f-bld': 'К2' } }],
    project: { name: 'ЖК Рассвет', values: { 'f-proj': 'ЖК-1' } },
    fieldIdByNumber: new Map([
      [1, 'f-num'],
      [2, 'f-money'],
      [3, 'f-list'],
      [4, 'f-bld'],
      [5, 'f-proj'],
    ]),
    optionLabels: new Map([['opt-1', 'Первый']]),
    ...overrides,
  };
}

/** Создаёт узел литерала для сокращения записи тестовых AST. */
const lit = (value: unknown): FormulaNode => ({ kind: 'literal', value: value as never });

/** Создаёт узел вызова функции `FormulaNode`. */
const fn = (name: string, ...args: FormulaNode[]): FormulaNode =>
  ({ kind: 'call', fn: name, args }) as FormulaNode;

/** Создаёт узел оператора `FormulaNode`. */
const op = (name: string, ...args: FormulaNode[]): FormulaNode =>
  ({ kind: 'op', op: name, args }) as FormulaNode;

describe('scheme-formula.helpers — покрытие веток', () => {
  it('обрабатывает null/undefined формулы, предел глубины и неизвестный kind', () => {
    const ctx = makeCtx();
    expect(evalSchemeTextFormula(null, ctx)).toBe('Карточка по умолчанию');
    expect(evalSchemeDescriptionFormula(undefined, ctx)).toBe('');
    expect(evalSchemeFieldFormula(null, ctx)).toBeNull();
    expect(evalSchemeFieldFormula({ kind: 'unknown' } as unknown as FormulaNode, ctx)).toBeNull();

    // Глубина > 24 через цепочку if(true, inner) возвращает null с нижнего уровня.
    let deep: FormulaNode = lit('ok');
    for (let i = 0; i < 26; i++) deep = fn('if', lit(true), deep);
    expect(evalSchemeFieldFormula(deep, ctx)).toBeNull();
  });

  it('вычисляет все арифметические и сравнительные операторы evalOp и фолбэки toNumber', () => {
    const ctx = makeCtx();
    const cases: [FormulaNode, unknown][] = [
      [
        op(
          'add',
          { kind: 'field', source: { kind: 'self' }, number: 1 },
          { kind: 'field', source: { kind: 'self' }, number: 2 },
        ),
        265.5,
      ],
      [op('sub', lit(10), lit(3)), 7],
      [op('mul', lit(4), lit('2.5')), 10],
      [op('div', lit(10), lit(0)), 0],
      [op('div', lit(10), lit(2)), 5],
      [op('eq', lit(5), lit(5)), true],
      [op('ne', lit('a'), lit('b')), true],
      [op('lt', lit(1), lit(2)), true],
      [op('le', lit('a'), lit('a')), true],
      [op('ge', lit('b'), lit('a')), true],
      [op('bad', lit(1)), null],
    ];
    for (const [node, expected] of cases) {
      expect(evalSchemeFieldFormula(node, ctx)).toBe(expected);
    }
  });

  it('вычисляет все функции evalCall (логика, округление, строки, даты)', () => {
    const ctx = makeCtx();
    const cases: [FormulaNode, unknown][] = [
      [fn('if', lit(false), lit('yes')), null],
      [fn('and', lit(true), lit(false)), false],
      [fn('or', lit(false), lit(1)), true],
      [fn('not', lit(false)), true],
      [fn('roundup', lit(1.21), lit(1)), 1.3],
      [fn('rounddown', lit(1.29), lit(1)), 1.2],
      [fn('abs', lit(-7)), 7],
      [fn('right', lit('ABCDEF'), lit(2)), 'EF'],
      [fn('right', lit('ABCDEF'), lit(0)), ''],
      [fn('len', lit('ABC')), 3],
      [fn('text', lit(42)), '42'],
      [fn('unknownFn'), null],
      [fn('year', lit('2026-05-14T00:00:00.000Z')), 2026],
      [fn('month', lit('2026-05-14T00:00:00.000Z')), 5],
      [fn('day', lit(new Date('2026-05-14T00:00:00.000Z'))), 14],
      [fn('year', lit('not-a-date')), null],
      [fn('month', lit(123)), null],
      [fn('day', lit('')), null],
      [fn('datedif', lit('bad'), lit('2026-01-01')), null],
    ];
    for (const [node, expected] of cases) {
      expect(evalSchemeFieldFormula(node, ctx)).toBe(expected);
    }
  });

  it('разрешает источники field/system и форматирует массивы, деньги и boolean в текст', () => {
    const ctx = makeCtx();
    expect(
      evalSchemeFieldFormula(
        { kind: 'system', source: { kind: 'project' }, entity: 'node', key: 'title' },
        ctx,
      ),
    ).toBe('ЖК Рассвет');
    expect(
      evalSchemeFieldFormula(
        {
          kind: 'system',
          source: { kind: 'folder_nearest', kindId: 'kind-kit' },
          entity: 'node',
          key: 'name',
        },
        ctx,
      ),
    ).toBe('Раздел АР');
    expect(
      evalSchemeFieldFormula(
        {
          kind: 'system',
          source: { kind: 'folder_nearest', kindId: 'missing' },
          entity: 'node',
          key: 'name',
        },
        ctx,
      ),
    ).toBe('');
    expect(
      evalSchemeFieldFormula(
        { kind: 'system', source: { kind: 'self' }, entity: 'node', key: 'other' as never },
        ctx,
      ),
    ).toBeNull();
    expect(
      evalSchemeFieldFormula(
        { kind: 'system', source: { kind: 'self' }, entity: 'node', key: 'name' },
        makeCtx({ folder: null }),
      ),
    ).toBe('ЖК Рассвет');

    expect(
      evalSchemeFieldFormula({ kind: 'field', source: { kind: 'self' }, number: 999 }, ctx),
    ).toBeNull();
    expect(
      evalSchemeFieldFormula(
        { kind: 'field', source: { kind: 'folder_nearest', kindId: 'kind-kit' }, number: 1 },
        ctx,
      ),
    ).toBe('15.5');
    expect(
      evalSchemeFieldFormula(
        { kind: 'field', source: { kind: 'folder_nearest', kindId: 'kind-bld' }, number: 4 },
        ctx,
      ),
    ).toBe('К2');
    expect(
      evalSchemeFieldFormula(
        { kind: 'field', source: { kind: 'self' }, number: 5 },
        makeCtx({ folder: null }),
      ),
    ).toBe('ЖК-1');

    expect(evalSchemeTextFormula({ kind: 'field', source: { kind: 'self' }, number: 3 }, ctx)).toBe(
      'Первый, opt-2',
    );
    expect(evalSchemeTextFormula({ kind: 'field', source: { kind: 'self' }, number: 2 }, ctx)).toBe(
      '250',
    );
    expect(evalSchemeTextFormula(lit(true), ctx)).toBe('true');
    expect(
      evalSchemeFieldFormula(op('add', lit('bad'), lit({ amount: 'bad' }), lit(null)), ctx),
    ).toBe(0);
    expect(evalSchemeDescriptionFormula(lit({ unknownObj: true }), ctx)).toBe('');
  });
});
