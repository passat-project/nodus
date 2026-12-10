import { describe, expect, it } from 'vitest';
import type { ConditionPredicate, FormulaNode, StepCondition } from '@nodus/contracts';

import { evaluateSchemeCondition } from './scheme-condition.helpers.js';

const FIELD_A = '11111111-1111-4111-8111-111111111111';

/** Создаёт предикат условия для тестирования системных и cf-полей. */
const pred = (field: string, op: string, value: unknown): ConditionPredicate =>
  ({ kind: 'field', field, op, value }) as unknown as ConditionPredicate;

/** Создаёт литерал, вызов функции и оператор для AST-условий. */
const lit = (value: unknown): FormulaNode => ({ kind: 'literal', value: value as never });
const fn = (name: string, ...args: FormulaNode[]): FormulaNode =>
  ({ kind: 'call', fn: name, args }) as FormulaNode;
const op = (name: string, ...args: FormulaNode[]): FormulaNode =>
  ({ kind: 'op', op: name, args }) as FormulaNode;

describe('scheme-condition.helpers — покрытие веток', () => {
  it('оценивает пустые условия и предикаты filled/not_filled/ne/contains/not_contains/lt/lte/gt', () => {
    const rec = (
      where: ConditionPredicate[],
      quantifier: 'any' | 'none' = 'any',
    ): StepCondition => ({
      kind: 'records',
      query: { subject: { kind: 'project' }, quantifier, where },
    });
    expect(evaluateSchemeCondition(null, {})).toBe(true);
    expect(evaluateSchemeCondition(rec([]), {})).toBe(true);
    expect(evaluateSchemeCondition(rec([], 'none'), {})).toBe(false);

    const where = [
      pred(`cf.${FIELD_A}`, 'filled', null),
      pred('missingSys', 'not_filled', null),
      pred('title', 'contains', 'школ'),
      pred('title', 'not_contains', 'больниц'),
      pred('tags', 'contains', 'ar'),
      pred('tags', 'not_contains', 'kr'),
      pred('code', 'ne', 'B'),
      pred('code', 'lt', 'Z'),
      pred('num', 'lte', 10),
      pred('num', 'gt', 1),
    ];
    expect(
      evaluateSchemeCondition(rec(where), {
        [FIELD_A]: 'ok',
        title: 'Школа №1',
        tags: ['ar'],
        code: 'A',
        num: 5,
      }),
    ).toBe(true);
    expect(evaluateSchemeCondition(rec([pred('num', 'contains', '5')]), { num: 5 })).toBe(false);
    expect(evaluateSchemeCondition(rec([pred('num', 'not_contains', '5')]), { num: 5 })).toBe(true);
    expect(evaluateSchemeCondition(rec([pred('num', 'gt', 5)]), { num: null })).toBe(false);
  });

  it('оценивает formula-условия: not, or, if, is_empty, coalesce, sub/mul/div, concat, system и глубину', () => {
    const fCond: StepCondition = {
      kind: 'formula',
      formula: fn(
        'or',
        fn('not', lit(true)),
        fn(
          'if',
          fn('is_empty', {
            kind: 'system',
            source: { kind: 'project' },
            entity: 'node',
            key: 'empty',
          }),
          op('eq', fn('coalesce', lit(null), lit('OK')), op('concat', lit('O'), lit('K'))),
          lit(false),
        ),
      ),
    };
    expect(evaluateSchemeCondition(fCond, { empty: '' })).toBe(true);
    expect(
      evaluateSchemeCondition(
        {
          kind: 'formula',
          formula: op(
            'le',
            op('div', op('mul', lit(2), lit(5)), lit(2)),
            op('sub', lit(10), lit(5)),
          ),
        },
        {},
      ),
    ).toBe(true);
    expect(
      evaluateSchemeCondition(
        { kind: 'formula', formula: op('ne', op('div', lit(1), lit(0)), lit(1)) },
        {},
      ),
    ).toBe(true);
    expect(
      evaluateSchemeCondition({ kind: 'formula', formula: op('ge', lit('b'), lit('a')) }, {}),
    ).toBe(true);

    let node: FormulaNode = lit(true);
    for (let i = 0; i < 26; i++) node = fn('and', node);
    expect(evaluateSchemeCondition({ kind: 'formula', formula: node }, {})).toBe(false);
  });
});
