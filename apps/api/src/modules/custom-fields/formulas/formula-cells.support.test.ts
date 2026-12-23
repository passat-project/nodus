import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, FORMULA_LIMITS, type FormulaNode, type FormulaSource } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import type { EmployeeFormulaValues } from '../../directory/ports/employee-formula-values.port.js';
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
import { FormulaContextService, NIL_ACTOR_ID } from './formula-context.service.js';
import {
  ACTOR_OLYA,
  CF_USER_REF,
  makeEmployeeDictionaryReader,
  makeEmployeeFormulaSnapshot,
  makeEmployeeRecordReader,
  OLYA_PROFILE,
  PETYA_PROFILE,
  PROJ_1,
  U_OLYA,
  U_PETYA,
} from './formula-employee.test-helper.js';
import { buildFieldDefinition, buildFormulaRecord } from './formula-context.test-helper.js';
import {
  buildCreationHostData,
  evaluateFormula,
  evaluateFormulaBatch,
} from './formula-evaluate.js';
import type { FormulaMetaService } from './formula-meta.service.js';
import { FormulaValuesService } from './formula-values.service.js';

/** Юнит-тесты хелперов ячеек-формул (`formula-cells.support.ts`) и веток `formula-evaluate.ts`. */

const H1 = '10000000-0000-4000-8000-000000000011';
const H2 = '10000000-0000-4000-8000-000000000012';
const F1 = '20000000-0000-4000-8000-000000000011';
const F2 = '20000000-0000-4000-8000-000000000012';
const F_NUM = '20000000-0000-4000-8000-000000000013';
const F_TASK_REF = '20000000-0000-4000-8000-000000000014';
const F_USER_MULTI = '20000000-0000-4000-8000-000000000015';
const TASK_REF_TARGET = '30000000-0000-4000-8000-000000000099';
const PLACE_1 = '40000000-0000-4000-8000-000000000011';

/** Компактные фабрики узлов AST для тестов формул. */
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

/** Собирает зависимости `evaluateFormula` с настраиваемыми профилями, записями и подзадачами. */
function makeEvalDeps(
  opts: {
    profiles?: Record<string, typeof OLYA_PROFILE>;
    records?: Record<string, ReturnType<typeof buildFormulaRecord>>;
    subtasks?: ReturnType<typeof buildFormulaRecord>[];
  } = {},
) {
  const rows = [
    ...makeEmployeeFormulaSnapshot().byNumber.values(),
    buildFieldDefinition({ id: F_NUM, number: 12, type: 'number', name: 'Сумма' }),
    buildFieldDefinition({ id: F_TASK_REF, number: 13, type: 'task', name: 'Основание' }),
    buildFieldDefinition({
      id: F_USER_MULTI,
      number: 14,
      type: 'user',
      name: 'Соисполнители',
      settings: { multiple: true },
    }),
  ];
  const snap = makeEmployeeFormulaSnapshot(rows);
  const employeeValues: EmployeeFormulaValues = {
    loadProfiles: vi.fn(async (ids) => {
      const map = new Map();
      for (const id of ids) if (opts.profiles?.[id]) map.set(id, opts.profiles[id]);
      return map;
    }),
  };
  const reader = makeEmployeeRecordReader({
    [PROJ_1]: buildFormulaRecord({ kind: 'project', id: PROJ_1, projectId: null }),
    ...opts.records,
  });
  if (opts.subtasks) reader.subtasks = vi.fn(async () => opts.subtasks!);
  const values = new FormulaValuesService(makeEmployeeDictionaryReader());
  const engine = new FormulaEngineProvider();
  const context = new FormulaContextService(
    reader,
    engine,
    values,
    undefined,
    undefined,
    employeeValues,
  );
  const meta = { snapshot: vi.fn(async () => snap) } as unknown as FormulaMetaService;
  return { deps: { meta, context, values, engine }, snap };
}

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
    const { snap } = makeEvalDeps();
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

describe('formula-evaluate: ветки employee, employeeCard, contains, ref_field и ошибки', () => {
  it('вычисляет системные поля employee, employeeCard, contains и ref_field', async () => {
    const hostData = buildFormulaRecord({
      id: H1,
      projectId: PROJ_1,
      values: { [CF_USER_REF]: U_PETYA, [F_TASK_REF]: TASK_REF_TARGET },
      system: { creator: U_OLYA },
    });
    const refTask = buildFormulaRecord({
      id: TASK_REF_TARGET,
      projectId: PROJ_1,
      system: { title: 'Проект АР' },
    });
    const { deps } = makeEvalDeps({
      profiles: { [U_OLYA]: OLYA_PROFILE, [U_PETYA]: PETYA_PROFILE },
      records: { [TASK_REF_TARGET]: refTask },
    });

    expect(
      await evaluateFormula(
        deps,
        'task',
        H1,
        sys({ kind: 'current_user' }, 'employee', 'departmentName'),
        {
          actor: ACTOR_OLYA,
          hostData,
          fieldType: 'text',
        },
      ),
    ).toEqual({ value: 'Отдел КЖ', error: null });
    expect(
      await evaluateFormula(deps, 'task', H1, fld({ kind: 'current_user' }, 10), {
        actor: ACTOR_OLYA,
        hostData,
        fieldType: 'text',
      }),
    ).toEqual({ value: 'PART', error: null });
    expect(
      await evaluateFormula(
        deps,
        'task',
        H1,
        {
          kind: 'call',
          fn: 'contains',
          args: [sys({ kind: 'ref_field', field: 11 }, 'employee', 'roles'), lit('сотрудник')],
        },
        { actor: ACTOR_OLYA, hostData },
      ),
    ).toEqual({ value: true, error: null });
    expect(
      await evaluateFormula(
        deps,
        'task',
        H1,
        sys({ kind: 'ref_field', field: 13 }, 'task', 'title'),
        {
          actor: ACTOR_OLYA,
          hostData,
        },
      ),
    ).toEqual({ value: 'Проект АР', error: null });
  });

  it('возвращает source_unavailable/null при пустом current_user и type_mismatch при несовпадающем типе', async () => {
    const hostData = buildFormulaRecord({ id: H1, projectId: PROJ_1 });
    const { deps } = makeEvalDeps({ profiles: {} });
    const posAst = sys({ kind: 'current_user' }, 'employee', 'position');

    expect(await evaluateFormula(deps, 'task', H1, posAst, { hostData })).toEqual({
      value: null,
      error: { code: 'source_unavailable', message: 'formula source is not available' },
    });
    expect(
      await evaluateFormula(deps, 'task', H1, posAst, {
        actor: { ...ACTOR_OLYA, id: NIL_ACTOR_ID },
        hostData,
      }),
    ).toEqual({
      value: null,
      error: { code: 'source_unavailable', message: 'formula source is not available' },
    });

    const petyaDeps = makeEvalDeps({ profiles: { [U_PETYA]: PETYA_PROFILE } }).deps;
    const petyaActor = { ...ACTOR_OLYA, id: U_PETYA };
    expect(
      await evaluateFormula(petyaDeps, 'task', H1, fld({ kind: 'current_user' }, 10), {
        actor: petyaActor,
        hostData,
      }),
    ).toEqual({
      value: null,
      error: null,
    });
    expect(
      await evaluateFormula(
        petyaDeps,
        'task',
        H1,
        {
          kind: 'call',
          fn: 'contains',
          args: [sys({ kind: 'current_user' }, 'employee', 'roles'), lit('ГИП')],
        },
        { actor: petyaActor, hostData },
      ),
    ).toEqual({ value: false, error: null });
    expect(
      await evaluateFormula(deps, 'task', H1, lit('не число'), {
        actor: ACTOR_OLYA,
        hostData,
        fieldId: F_NUM,
      }),
    ).toEqual({
      value: null,
      error: { code: 'type_mismatch', message: 'formula result does not fit number' },
    });
  });

  it('обрабатывает ошибки вычисления, лимит выборки, пустой batch и конфликт проекта создания', async () => {
    const { deps } = makeEvalDeps({
      records: { 'node-1': buildFormulaRecord({ kind: 'node', id: 'node-1', projectId: PROJ_1 }) },
      subtasks: Array.from({ length: FORMULA_LIMITS.selection + 1 }, (_, i) =>
        buildFormulaRecord({ id: `sub-${i}`, projectId: PROJ_1 }),
      ),
    });

    expect(await evaluateFormulaBatch(deps, 'task', H1, [])).toEqual([]);
    await expect(
      buildCreationHostData(deps.context, 'task', { nodeId: 'node-1', projectId: 'other-proj' }),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });

    const hostData = buildFormulaRecord({ id: H1, projectId: PROJ_1 });
    const divZero = await evaluateFormula(
      deps,
      'task',
      H1,
      { kind: 'op', op: 'div', args: [lit(1), lit(0)] },
      { actor: ACTOR_OLYA, hostData },
    );
    expect(divZero.value).toBeNull();
    expect(divZero.error?.code).toBe('division_by_zero');

    const overflow = await evaluateFormula(
      deps,
      'task',
      H1,
      { kind: 'aggregate', from: { kind: 'related', selector: { kind: 'subtasks' } }, fn: 'count' },
      { actor: ACTOR_OLYA, hostData },
    );
    expect(overflow).toEqual({
      value: null,
      error: {
        code: 'selection_limit',
        message: `aggregate selection exceeds ${FORMULA_LIMITS.selection} records`,
      },
    });
  });
});
