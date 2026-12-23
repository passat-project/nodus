import { describe, expect, it, vi } from 'vitest';
import { FORMULA_LIMITS, type FormulaNode } from '@nodus/contracts';

import type { EmployeeFormulaValues } from '../../directory/ports/employee-formula-values.port.js';
import type { RegistryFormulaValues } from '../../registries/ports/registry-formula-values.port.js';
import { FormulaEngineProvider } from '../ports/formula-engine.provider.js';
import { buildFieldDefinition, buildFormulaRecord } from './formula-context.test-helper.js';
import {
  createFormulaCache,
  FormulaContextService,
  NIL_ACTOR_ID,
} from './formula-context.service.js';
import {
  ACTOR_OLYA,
  CF_EMP_TAG,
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
import { buildCreationHostData, evaluateFormulaBatch } from './formula-evaluate.js';
import type { FormulaMetaService } from './formula-meta.service.js';
import { FormulaValuesService } from './formula-values.service.js';

/** Юнит-тесты батч-сборки контекста формул (`formula-context.service.ts` строки 187–215 и смежные). */

const TASK_1 = '10000000-0000-4000-8000-000000000101';
const TASK_REF_ID = '10000000-0000-4000-8000-000000000102';
const PARENT_1 = '10000000-0000-4000-8000-000000000103';
const NODE_1 = '10000000-0000-4000-8000-000000000104';
const REG_1 = '10000000-0000-4000-8000-000000000105';
const CF_TASK_REF = '30000000-0000-4000-8000-000000000099';

const AST_CURRENT_USER: FormulaNode = {
  kind: 'field',
  source: { kind: 'current_user' },
  number: 10,
};
const AST_RECORD_USER: FormulaNode = {
  kind: 'system',
  source: { kind: 'record_user', role: 'creator' },
  entity: 'employee',
  key: 'position',
};
const AST_USER_REF: FormulaNode = {
  kind: 'system',
  source: { kind: 'ref_field', field: 11 },
  entity: 'employee',
  key: 'departmentName',
};
const AST_TASK_REF: FormulaNode = {
  kind: 'system',
  source: { kind: 'ref_field', field: 12 },
  entity: 'task',
  key: 'title',
};
const AST_REG_LOOKUP: FormulaNode = {
  kind: 'registry_lookup',
  registryId: REG_1,
  mode: 'exact',
  scope: 'all',
  lookup: { kind: 'literal', value: 'x' },
  matchAttr: 1,
  returnAttr: 2,
};

/** Собирает стенд `FormulaContextService` с моками сотрудников, реестров и записей. */
function makeBatchStand(opts: { registryRowsCount?: number } = {}) {
  const rows = [
    ...makeEmployeeFormulaSnapshot().byNumber.values(),
    buildFieldDefinition({ id: CF_TASK_REF, number: 12, type: 'task', name: 'Основание' }),
  ];
  const snap = makeEmployeeFormulaSnapshot(rows);
  const reader = makeEmployeeRecordReader({
    [PROJ_1]: buildFormulaRecord({ kind: 'project', id: PROJ_1, projectId: null }),
    [NODE_1]: buildFormulaRecord({ kind: 'node', id: NODE_1, projectId: PROJ_1 }),
    [PARENT_1]: buildFormulaRecord({ id: PARENT_1, projectId: PROJ_1, nodeId: NODE_1 }),
    [TASK_1]: buildFormulaRecord({
      id: TASK_1,
      projectId: PROJ_1,
      values: { [CF_USER_REF]: U_PETYA, [CF_TASK_REF]: TASK_REF_ID },
      system: { creator: U_OLYA },
    }),
    [TASK_REF_ID]: buildFormulaRecord({
      id: TASK_REF_ID,
      projectId: PROJ_1,
      system: { title: 'Исходная задача' },
    }),
  });
  const loadProfiles = vi.fn(async (ids: readonly string[]) => {
    const map = new Map<string, typeof OLYA_PROFILE>();
    if (ids.includes(U_OLYA)) map.set(U_OLYA, OLYA_PROFILE);
    if (ids.includes(U_PETYA)) map.set(U_PETYA, PETYA_PROFILE);
    return map;
  });
  const employeeValues: EmployeeFormulaValues = { loadProfiles };
  const registries: RegistryFormulaValues = {
    record: vi.fn(async () => null),
    rowsInScope: vi.fn(async () =>
      Array.from({ length: opts.registryRowsCount ?? 0 }, (_, idx) =>
        buildFormulaRecord({ kind: 'registry_row', id: `row-${idx}`, projectId: PROJ_1 }),
      ),
    ),
  };
  const values = new FormulaValuesService(makeEmployeeDictionaryReader());
  const engine = new FormulaEngineProvider();
  const context = new FormulaContextService(
    reader,
    engine,
    values,
    registries,
    undefined,
    employeeValues,
  );
  const meta = { snapshot: vi.fn(async () => snap) } as unknown as FormulaMetaService;
  return { context, reader, loadProfiles, registries, snap, meta, values, engine };
}

describe('FormulaContextService: батч-сборка, trustHost и предзагрузка (строки 187–215)', () => {
  it('разделяет visibilityActor и actingUserId при trustHost=true и игнорирует NIL_ACTOR_ID', async () => {
    const { context, reader, loadProfiles, snap } = makeBatchStand();

    // При trustHost=true читатель записей не получает actor, но actingUserId и current_user сохраняются.
    const trusted = await context.build({
      hostKind: 'task',
      hostId: TASK_1,
      asts: [AST_CURRENT_USER, AST_TASK_REF],
      snapshot: snap,
      actor: ACTOR_OLYA,
      trustHost: true,
    });
    expect(trusted).not.toBeNull();
    expect(trusted?.actingUserId).toBe(U_OLYA);
    expect(trusted?.resolver.single({ kind: 'current_user' })?.value(10)).toBe('PART');
    expect(trusted?.resolver.single({ kind: 'ref_field', field: 12 })?.system?.('title')).toBe(
      'Исходная задача',
    );
    const taskRecordCall = (reader.record as ReturnType<typeof vi.fn>).mock.calls.find(
      ([kind, id]) => kind === 'task' && id === TASK_1,
    );
    expect(taskRecordCall?.[2]?.actor).toBeUndefined();
    const refRecordCall = (reader.record as ReturnType<typeof vi.fn>).mock.calls.find(
      ([kind, id]) => kind === 'task' && id === TASK_REF_ID,
    );
    expect(refRecordCall?.[2]?.actor).toBeUndefined();
    expect(loadProfiles).toHaveBeenCalledWith([U_OLYA], undefined);

    // При NIL_ACTOR_ID действующий пользователь не подставляется и профиль не запрашивается.
    loadProfiles.mockClear();
    const nilCtx = await context.build({
      hostKind: 'task',
      hostId: TASK_1,
      asts: [AST_CURRENT_USER],
      snapshot: snap,
      actor: { ...ACTOR_OLYA, id: NIL_ACTOR_ID },
    });
    expect(nilCtx?.actingUserId).toBeUndefined();
    expect(nilCtx?.resolver.single({ kind: 'current_user' })).toBeNull();
    expect(loadProfiles).not.toHaveBeenCalled();
  });

  it('предзагружает current_user, record_user, ref_field(user) и ref_field(task) за 1 батч и переиспользует cache', async () => {
    const { context, reader, loadProfiles, snap } = makeBatchStand();
    const cache = createFormulaCache();
    delete cache.employees;

    const first = await context.build(
      {
        hostKind: 'task',
        hostId: TASK_1,
        asts: [AST_CURRENT_USER, AST_RECORD_USER, AST_USER_REF, AST_TASK_REF],
        snapshot: snap,
        actor: ACTOR_OLYA,
      },
      undefined,
      cache,
    );
    expect(first).not.toBeNull();
    expect(loadProfiles).toHaveBeenCalledTimes(1);
    expect(loadProfiles.mock.calls[0]?.[0]).toEqual(expect.arrayContaining([U_OLYA, U_PETYA]));
    // ref_field(user) разрешается через профиль сотрудника без вызова reader.record.
    expect(
      first?.resolver.single({ kind: 'ref_field', field: 11 })?.system?.('departmentName'),
    ).toBe('Отдел АР');
    expect(
      first?.resolver.single({ kind: 'record_user', role: 'creator' })?.system?.('position'),
    ).toBe('Инженер');
    const recordIds = (reader.record as ReturnType<typeof vi.fn>).mock.calls.map(([, id]) => id);
    expect(recordIds).not.toContain(U_PETYA);
    expect(recordIds).toContain(TASK_REF_ID);

    // Повторный вызов на том же cache не делает новых запросов профилей.
    await context.build(
      {
        hostKind: 'task',
        hostId: TASK_1,
        asts: [AST_CURRENT_USER, AST_USER_REF],
        snapshot: snap,
        actor: ACTOR_OLYA,
      },
      undefined,
      cache,
    );
    expect(loadProfiles).toHaveBeenCalledTimes(1);
  });

  it('собирает контекст создания для evaluateFormulaBatch и фиксирует переполнение registry_lookup', async () => {
    const { context, loadProfiles, registries, snap, meta, values, engine } = makeBatchStand({
      registryRowsCount: FORMULA_LIMITS.selection + 1,
    });
    const cache = createFormulaCache();
    const hostData = await buildCreationHostData(
      context,
      'task',
      { parentId: PARENT_1 },
      { actor: ACTOR_OLYA, cache },
    );
    expect(hostData.projectId).toBe(PROJ_1);
    expect(hostData.nodeId).toBe(NODE_1);
    expect(hostData.system.creator).toBe(U_OLYA);

    const built = await context.build(
      {
        hostKind: 'task',
        hostId: hostData.id,
        asts: [AST_CURRENT_USER, AST_REG_LOOKUP],
        snapshot: snap,
        actor: ACTOR_OLYA,
        hostData,
      },
      undefined,
      cache,
    );
    expect(built?.overflowed).toBe(true);
    expect(built?.overflowedSources?.has(`registry_lookup:${REG_1}:all`)).toBe(true);
    expect(registries.rowsInScope).toHaveBeenCalledTimes(1);
    expect(OLYA_PROFILE.values[CF_EMP_TAG]).toBeDefined();

    // Пакетный прогон создания на общем контексте (evaluateFormulaBatch): 1 батч профилей, изоляция overflow.
    loadProfiles.mockClear();
    const batch = await evaluateFormulaBatch(
      { meta, context, values, engine },
      'task',
      hostData.id,
      [AST_CURRENT_USER, AST_REG_LOOKUP],
      { actor: ACTOR_OLYA, creation: { parentId: PARENT_1 } },
    );
    expect(loadProfiles).toHaveBeenCalledTimes(1);
    expect(batch[0]).toEqual({ value: 'PART', error: null });
    expect(batch[1]).toEqual({
      value: null,
      error: {
        code: 'selection_limit',
        message: `aggregate selection exceeds ${FORMULA_LIMITS.selection} records`,
      },
    });
  });
});
