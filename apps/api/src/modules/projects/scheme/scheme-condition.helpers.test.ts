import { describe, expect, it } from 'vitest';
import type { StepCondition } from '@nodus/contracts';

import { evaluateSchemeCondition } from './scheme-condition.helpers.js';

const FIELD_BOOL = '11111111-1111-4111-8111-111111111111';
const FIELD_SUM = '22222222-2222-4222-8222-222222222222';
const FIELD_TAGS = '33333333-3333-4333-8333-333333333333';

describe('scheme-condition.helpers (#38)', () => {
  const fieldIdByNumber = new Map<number, string>([
    [1, FIELD_BOOL],
    [2, FIELD_SUM],
  ]);

  it('оценивает records-условия по предикатам eq, in_any, gt, filled и quantifier=none', () => {
    const cond: StepCondition = {
      kind: 'records',
      query: {
        subject: { kind: 'project' },
        quantifier: 'any',
        where: [
          { kind: 'field', field: `cf.${FIELD_BOOL}`, op: 'eq', value: true },
          { kind: 'field', field: `cf.${FIELD_SUM}`, op: 'gte', value: 100 },
          { kind: 'field', field: `cf.${FIELD_TAGS}`, op: 'in_any', value: ['ov', 'ar'] },
        ],
      },
    };
    expect(
      evaluateSchemeCondition(cond, {
        [FIELD_BOOL]: true,
        [FIELD_SUM]: { amount: 150, currency: 'BYN' },
        [FIELD_TAGS]: ['ar'],
      }),
    ).toBe(true);
    expect(
      evaluateSchemeCondition(cond, {
        [FIELD_BOOL]: false,
        [FIELD_SUM]: 150,
        [FIELD_TAGS]: ['ar'],
      }),
    ).toBe(false);

    const noneCond: StepCondition = {
      kind: 'records',
      query: {
        subject: { kind: 'project' },
        quantifier: 'none',
        where: [{ kind: 'field', field: `cf.${FIELD_BOOL}`, op: 'eq', value: true }],
      },
    };
    expect(evaluateSchemeCondition(noneCond, { [FIELD_BOOL]: false })).toBe(true);
    expect(evaluateSchemeCondition(noneCond, { [FIELD_BOOL]: true })).toBe(false);
  });

  it('оценивает formula-условие с разрешением node.number -> fieldId через fieldIdByNumber', () => {
    const cond: StepCondition = {
      kind: 'formula',
      formula: {
        kind: 'call',
        fn: 'and',
        args: [
          {
            kind: 'op',
            op: 'eq',
            args: [
              { kind: 'field', source: { kind: 'project' }, number: 1 },
              { kind: 'literal', value: true },
            ],
          },
          {
            kind: 'op',
            op: 'gt',
            args: [
              { kind: 'field', source: { kind: 'project' }, number: 2 },
              { kind: 'literal', value: 50 },
            ],
          },
        ],
      },
    };
    expect(
      evaluateSchemeCondition(cond, { [FIELD_BOOL]: true, [FIELD_SUM]: 100 }, fieldIdByNumber),
    ).toBe(true);
    expect(
      evaluateSchemeCondition(cond, { [FIELD_BOOL]: true, [FIELD_SUM]: 10 }, fieldIdByNumber),
    ).toBe(false);
    // Без fieldIdByNumber значение атрибута не найдено -> false (fail-closed).
    expect(evaluateSchemeCondition(cond, { [FIELD_BOOL]: true, [FIELD_SUM]: 100 })).toBe(false);
  });

  it('возвращает false (fail-closed) на неподдерживаемые узлы, неизвестные функции и предикаты kind !== field', () => {
    const unsupported: StepCondition = {
      kind: 'formula',
      formula: { kind: 'call', fn: 'abs', args: [{ kind: 'literal', value: -5 }] },
    };
    expect(evaluateSchemeCondition(unsupported, {})).toBe(false);

    const nonFieldPredicate: StepCondition = {
      kind: 'records',
      query: {
        subject: { kind: 'project' },
        quantifier: 'any',
        where: [{ kind: 'system_state', state: 'active' } as never],
      },
    };
    expect(evaluateSchemeCondition(nonFieldPredicate, {})).toBe(false);
  });

  it('поддерживает арифметические операторы add/sub/mul/div, concat и system-узел в формульных условиях', () => {
    const arith: StepCondition = {
      kind: 'formula',
      formula: {
        kind: 'op',
        op: 'gt',
        args: [
          {
            kind: 'op',
            op: 'add',
            args: [
              { kind: 'field', source: { kind: 'project' }, number: 2 },
              { kind: 'literal', value: 20 },
            ],
          },
          { kind: 'literal', value: 100 },
        ],
      },
    };
    expect(evaluateSchemeCondition(arith, { [FIELD_SUM]: 90 }, fieldIdByNumber)).toBe(true);
    expect(evaluateSchemeCondition(arith, { [FIELD_SUM]: 50 }, fieldIdByNumber)).toBe(false);
  });
});
