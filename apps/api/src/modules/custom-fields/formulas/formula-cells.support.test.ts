import { describe, expect, it } from 'vitest';
import { ErrorCode, FORMULA_LIMITS, type FormulaNode, type FormulaSource } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { FormulaEngineProvider } from '../ports/formula-engine.provider.js';
import type { FormulaCellRow } from './formula-cells.repository.js';
import {
  asCellError,
  assertFormulaAstValid,
  cellErrorOf,
  collectLockedFieldIds,
  collectOwnFormulaStates,
  refOf,
} from './formula-cells.support.js';
import { makeEmployeeFormulaSnapshot } from './formula-employee.test-helper.js';
import { buildFieldDefinition } from './formula-context.test-helper.js';

/** Юнит-тесты хелперов ячеек-формул (`formula-cells.support.ts`). */

const H1 = '10000000-0000-4000-8000-000000000011';
const H2 = '10000000-0000-4000-8000-000000000012';
const F1 = '20000000-0000-4000-8000-000000000011';
const F2 = '20000000-0000-4000-8000-000000000012';
const F_NUM = '20000000-0000-4000-8000-000000000013';
const F_USER_MULTI = '20000000-0000-4000-8000-000000000015';
const PLACE_1 = '40000000-0000-4000-8000-000000000011';

const lit = (value: string | number): FormulaNode => ({ kind: 'literal', value });
const fld = (source: FormulaSource, number: number): FormulaNode => ({
  kind: 'field',
  source,
  number,
});
const sys = (source: FormulaSource, entity: 'employee' | 'task', key: string): FormulaNode => ({
  kind: 'system',
  source,
  entity,
  key,
});

/** Создаёт минимальную строку таблицы `formula_cells` для тестов поддержки. */
const makeCellRow = (over: Partial<FormulaCellRow> = {}): FormulaCellRow => ({
  id: 'c1',
  hostKind: 'task',
  hostId: H1,
  fieldId: F1,
  ast: lit(1),
  error: null,
  computedAt: new Date('2026-01-01T00:00:00.000Z'),
  recalcDepth: 0,
  ...over,
});

describe('formula-cells.support: состояния, блокировки и assertFormulaAstValid', () => {
  it('collectOwnFormulaStates группирует собственные ячейки по хосту и нормализует ошибки', () => {
    expect(collectOwnFormulaStates([])).toEqual({ result: new Map(), ownByHost: new Map() });
    const c1 = makeCellRow({ id: 'c1', hostId: H1, fieldId: F1, error: null });
    const c2 = makeCellRow({
      id: 'c2',
      hostId: H1,
      fieldId: F2,
      error: { code: 'div_zero', message: 'Деление на ноль', number: 12 },
    });
    const c3 = makeCellRow({ id: 'c3', hostId: H2, fieldId: F1, error: {} });

    const { result, ownByHost } = collectOwnFormulaStates([c1, c2, c3]);
    expect(ownByHost.get(H1)).toEqual([F1, F2]);
    expect(ownByHost.get(H2)).toEqual([F1]);
    expect(result.get(H1)?.formulas).toEqual({
      [F1]: { origin: 'own' },
      [F2]: { origin: 'own', error: { code: 'div_zero', message: 'Деление на ноль', number: 12 } },
    });
    expect(result.get(H2)?.formulas[F1]?.error).toEqual({
      code: 'eval_failed',
      message: 'formula evaluation failed',
    });
    expect(cellErrorOf(null)).toBeNull();
    expect(asCellError({ code: 'cycle' }).code).toBe('cycle');
    expect(refOf(c1)).toEqual({ cellId: 'c1', hostKind: 'task', hostId: H1, fieldId: F1 });
  });

  it('collectLockedFieldIds учитывает собственные ячейки и формулы привязки места', () => {
    const snap = {
      ...makeEmployeeFormulaSnapshot(),
      bindingFormulas: new Map([
        [
          PLACE_1,
          [{ definitionId: F2, targetKind: 'process_type', targetId: PLACE_1, ast: lit('x') }],
        ],
      ]),
    };
    expect([...collectLockedFieldIds([F1, F2, F_NUM], new Set([F1]), snap, PLACE_1)]).toEqual([
      F1,
      F2,
    ]);
    expect([...collectLockedFieldIds([F1, F2], new Set([F1]), snap, null)]).toEqual([F1]);
  });

  it('assertFormulaAstValid пропускает валидные формулы и режет ошибки с точным ErrorCode', () => {
    const engine = new FormulaEngineProvider();
    const snap = makeEmployeeFormulaSnapshot([
      ...makeEmployeeFormulaSnapshot().byNumber.values(),
      buildFieldDefinition({ id: F_NUM, number: 12, type: 'number', name: 'Сумма' }),
      buildFieldDefinition({
        id: F_USER_MULTI,
        number: 14,
        type: 'user',
        name: 'Соисполнители',
        settings: { multiple: true },
      }),
    ]);

    expect(() =>
      assertFormulaAstValid(engine, lit(10), 'task', snap, { type: 'number' }),
    ).not.toThrow();
    expect(() =>
      assertFormulaAstValid(engine, fld({ kind: 'self' }, 14), 'task', snap, {
        type: 'user',
        settings: { multiple: true },
      }),
    ).not.toThrow();

    expect(() =>
      assertFormulaAstValid(engine, lit('abc'), 'task', snap, { type: 'number' }),
    ).toThrowError(
      expect.objectContaining({ code: ErrorCode.FORMULA_TYPE_MISMATCH, httpStatus: 422 }),
    );
    expect(() =>
      assertFormulaAstValid(
        engine,
        sys({ kind: 'current_user' }, 'employee', 'displayName'),
        'task',
        snap,
        { type: 'text' },
      ),
    ).toThrowError(
      expect.objectContaining({ code: ErrorCode.FORMULA_SOURCE_FORBIDDEN, httpStatus: 422 }),
    );
    expect(() =>
      assertFormulaAstValid(engine, lit('а'.repeat(FORMULA_LIMITS.literalText + 1)), 'task', snap, {
        type: 'text',
      }),
    ).toThrowError(
      expect.objectContaining({ code: ErrorCode.FORMULA_LIMIT_EXCEEDED, httpStatus: 422 }),
    );
    expect(() =>
      assertFormulaAstValid(engine, { kind: 'unknown' } as unknown as FormulaNode, 'task', snap, {
        type: 'text',
      }),
    ).toThrowError(DomainException);
  });
});
