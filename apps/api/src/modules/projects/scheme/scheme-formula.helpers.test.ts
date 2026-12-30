import { describe, expect, it } from 'vitest';
import type { FormulaNode } from '@nodus/contracts';

import {
  evalSchemeDescriptionFormula,
  evalSchemeFieldFormula,
  evalSchemeTextFormula,
} from './scheme-formula.helpers.js';

describe('scheme-formula.helpers (#38)', () => {
  const fieldIdByNumber = new Map<number, string>([
    [10, 'f-mark'],
    [20, 'f-code'],
    [30, 'f-num'],
  ]);
  const optionLabels = new Map<string, string>([['opt-ar', 'АР']]);
  const ctx = {
    cardName: 'Разработка комплекта',
    folder: {
      name: 'АР-1',
      kindId: 'k-kit',
      values: { 'f-mark': 'opt-ar', 'f-num': 12.456 },
    },
    ancestors: [{ name: 'Корпус 1', kindId: 'k-bld', values: { 'f-code': 'К1' } }],
    project: { name: 'Школа №5', values: { 'f-code': 'ШК-05' } },
    fieldIdByNumber,
    optionLabels,
  };

  it('вычисляет канонический AST FormulaNode (op concat, field, system, folder_nearest, optionLabels)', () => {
    const ast: FormulaNode = {
      kind: 'op',
      op: 'concat',
      args: [
        { kind: 'literal', value: 'Работа ' },
        { kind: 'field', source: { kind: 'self' }, number: 10 },
        { kind: 'literal', value: ' · ' },
        {
          kind: 'system',
          source: { kind: 'folder_nearest', kindId: 'k-bld' },
          entity: 'node',
          key: 'name',
        },
        { kind: 'literal', value: ' (' },
        { kind: 'field', source: { kind: 'project' }, number: 20 },
        { kind: 'literal', value: ')' },
      ],
    };
    expect(evalSchemeTextFormula(ast, ctx)).toBe('Работа АР · Корпус 1 (ШК-05)');
  });

  it('обрезает заголовок до 200 символов и фолбэчит на cardName при пустом результате', () => {
    const longAst: FormulaNode = { kind: 'literal', value: 'А'.repeat(250) };
    expect(evalSchemeTextFormula(longAst, ctx)).toHaveLength(200);
    expect(evalSchemeTextFormula({ kind: 'literal', value: '   ' }, ctx)).toBe(ctx.cardName);
  });

  it('evalSchemeDescriptionFormula не обрезает до 200 и не подставляет cardName на пустой строке', () => {
    const longDesc: FormulaNode = { kind: 'literal', value: 'Б'.repeat(300) };
    expect(evalSchemeDescriptionFormula(longDesc, ctx)).toHaveLength(300);
    expect(evalSchemeDescriptionFormula({ kind: 'literal', value: '' }, ctx)).toBe('');
  });

  it('evalSchemeFieldFormula сохраняет исходный тип и поддерживает call-функции AST', () => {
    const roundAst: FormulaNode = {
      kind: 'call',
      fn: 'round',
      args: [
        { kind: 'field', source: { kind: 'self' }, number: 30 },
        { kind: 'literal', value: 1 },
      ],
    };
    expect(evalSchemeFieldFormula(roundAst, ctx)).toBe(12.5);

    const ifAst: FormulaNode = {
      kind: 'call',
      fn: 'if',
      args: [
        {
          kind: 'op',
          op: 'gt',
          args: [
            { kind: 'literal', value: 5 },
            { kind: 'literal', value: 2 },
          ],
        },
        {
          kind: 'call',
          fn: 'left',
          args: [
            { kind: 'literal', value: 'ABCDEF' },
            { kind: 'literal', value: 3 },
          ],
        },
        { kind: 'literal', value: 'NO' },
      ],
    };
    expect(evalSchemeFieldFormula(ifAst, ctx)).toBe('ABC');

    const dateDiffAst: FormulaNode = {
      kind: 'call',
      fn: 'datedif',
      args: [
        { kind: 'literal', value: '2026-12-01T00:00:00.000Z' },
        { kind: 'literal', value: '2026-12-11T00:00:00.000Z' },
      ],
    };
    expect(evalSchemeFieldFormula(dateDiffAst, ctx)).toBe(10);

    const dayOffAst: FormulaNode = {
      kind: 'call',
      fn: 'is_day_off',
      args: [{ kind: 'literal', value: '2026-04-20' }],
    };
    expect(evalSchemeFieldFormula(dayOffAst, ctx)).toBe(false);
    expect(
      evalSchemeFieldFormula(dayOffAst, { ...ctx, isDayOff: (iso) => iso === '2026-04-20' }),
    ).toBe(true);
  });
});
