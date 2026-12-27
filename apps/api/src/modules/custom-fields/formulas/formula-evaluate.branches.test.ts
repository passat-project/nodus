import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, FORMULA_LIMITS, type FormulaNode, type FormulaSource } from '@nodus/contracts';

import type { EmployeeFormulaValues } from '../../directory/ports/employee-formula-values.port.js';
import { FormulaEngineProvider } from '../ports/formula-engine.provider.js';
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

/** Юнит-тесты веток `formula-evaluate.ts` (employee, employeeCard, contains, ref_field и ошибки). */

const H1 = '10000000-0000-4000-8000-000000000011';
const F_NUM = '20000000-0000-4000-8000-000000000013';
const F_TASK_REF = '20000000-0000-4000-8000-000000000014';
const TASK_REF_TARGET = '30000000-0000-4000-8000-000000000099';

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
        { actor: ACTOR_OLYA, hostData, fieldType: 'text' },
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
        { actor: ACTOR_OLYA, hostData },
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
    ).toEqual({ value: null, error: null });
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
    for (const fieldType of ['text', 'long_text', 'link'] as const) {
      expect(
        await evaluateFormula(deps, 'task', H1, lit('   '), {
          actor: ACTOR_OLYA,
          hostData,
          fieldType,
        }),
      ).toEqual({ value: null, error: null });
    }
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
