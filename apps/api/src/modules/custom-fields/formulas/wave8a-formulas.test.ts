import { describe, expect, it, vi } from 'vitest';
import {
  ErrorCode,
  checkFormulaShape,
  formulaAttributeNumbers,
  formulaRegistryIds,
  type FormulaNode,
} from '@nodus/contracts';

import type { FormulaRecordData } from '../ports/record-values.port.js';
import { findBindingTargetsForChange } from './formula-binding-materialize.js';
import { assertFormulaRegistriesAccessible } from './formula-cells.support.js';
import { FormulaCellsService } from './formula-cells.service.js';
import { evaluateFormula } from './formula-evaluate.js';

const REG_A = '00000000-0000-4000-8000-000000000701';
const FIELD_BOOL = '00000000-0000-4000-8000-000000000702';
const HOST_1 = '00000000-0000-4000-8000-000000000703';
const ACTOR = { id: '00000000-0000-4000-8000-000000000704', permissions: [] };

/**
 * Покрытие контрактов и сервисов формул Волны 8A:
 * - проверка доступа к реестрам `registry_lookup` при сохранении формулы;
 * - отсутствие `type_mismatch` при `bool === false` в `evaluateFormula`;
 * - AST-валидация `folder_chain` по матрице источников и извлечение `registry_lookup`;
 * - предзаполнение `prefetchedHosts` в `FormulaCellsService.stateFor` (без N+1).
 */
describe('Wave 8A: формулы (безопасность, bool, AST и prefetchedHosts)', () => {
  it('assertFormulaRegistriesAccessible отклоняет архивный или недоступный реестр (422)', async () => {
    const ast: FormulaNode = {
      kind: 'registry_lookup',
      registryId: REG_A,
      lookup: { kind: 'literal', value: 'A' },
      matchAttr: 1,
      returnAttr: 2,
      mode: 'exact',
      scope: 'all',
    };
    expect(formulaRegistryIds(ast)).toEqual([REG_A]);

    const denied = {
      existsActive: vi.fn(async () => true),
      canViewRegistry: vi.fn(async () => false),
    };
    await expect(
      assertFormulaRegistriesAccessible(denied as never, ast, ACTOR),
    ).rejects.toMatchObject({
      code: ErrorCode.FORMULA_SOURCE_FORBIDDEN,
      httpStatus: 422,
    });

    const archived = {
      existsActive: vi.fn(async () => false),
      canViewRegistry: vi.fn(async () => true),
    };
    await expect(
      assertFormulaRegistriesAccessible(archived as never, ast, ACTOR),
    ).rejects.toMatchObject({
      code: ErrorCode.FORMULA_SOURCE_FORBIDDEN,
      httpStatus: 422,
    });

    const allowed = {
      existsActive: vi.fn(async () => true),
      canViewRegistry: vi.fn(async () => true),
    };
    await expect(
      assertFormulaRegistriesAccessible(allowed as never, ast, ACTOR),
    ).resolves.toBeUndefined();
    expect(allowed.existsActive).toHaveBeenCalledWith(REG_A, undefined);
    expect(allowed.canViewRegistry).toHaveBeenCalledWith(REG_A, ACTOR, undefined);
  });

  it('evaluateFormula: bool === false возвращает { value: null, error: null } без type_mismatch', async () => {
    const deps = {
      meta: {
        snapshot: vi.fn(async () => ({
          byId: new Map([[FIELD_BOOL, { id: FIELD_BOOL, type: 'bool', settings: {} }]]),
          byNumber: new Map(),
          bindingFormulas: new Map(),
        })),
      },
      context: {
        build: vi.fn(async () => ({
          resolver: {},
          host: { id: HOST_1 },
          depKeys: [],
          overflowed: false,
          placeFormula: () => null,
        })),
      },
      engine: {
        evaluate: vi.fn(() => ({ value: false, error: null })),
      },
      values: {
        materialize: vi.fn(async () => null),
      },
    };
    const res = await evaluateFormula(
      deps as never,
      'task',
      HOST_1,
      { kind: 'literal', value: false },
      { fieldId: FIELD_BOOL, fieldType: 'bool' },
    );
    expect(res).toEqual({ value: null, error: null });
    expect(deps.values.materialize).not.toHaveBeenCalled();
  });

  it('AST-валидатор запрещает aggregate(folder_chain) на неподдерживаемом хосте и учитывает registry_lookup', () => {
    const folderAgg: FormulaNode = {
      kind: 'aggregate',
      fn: 'count',
      from: { kind: 'folder_chain', kindId: REG_A },
    };
    const issues = checkFormulaShape(folderAgg, 'letter');
    expect(issues.some((i) => i.code === 'source_forbidden')).toBe(true);

    const lookup: FormulaNode = {
      kind: 'registry_lookup',
      registryId: REG_A,
      lookup: { kind: 'field', source: { kind: 'self' }, number: 10 },
      matchAttr: 11,
      upperAttr: 12,
      returnAttr: 13,
      mode: 'interval',
      scope: 'all',
    };
    expect([...formulaAttributeNumbers(lookup)].sort((a, b) => a - b)).toEqual([10, 11, 12, 13]);

    const lookupWithForbidden: FormulaNode = {
      ...lookup,
      lookup: { kind: 'aggregate', fn: 'count', from: { kind: 'folder_chain', kindId: REG_A } },
    };
    const typeIssues = checkFormulaShape(lookupWithForbidden, 'task', { typeDefault: true });
    expect(typeIssues.some((i) => i.code === 'type_default_forbidden')).toBe(true);
  });

  it('FormulaCellsService.stateFor использует prefetchedHosts без повторного чтения хостов', async () => {
    const recordFn = vi.fn(async () => null);
    const prefetched: FormulaRecordData = {
      kind: 'registry_row',
      id: HOST_1,
      projectId: null,
      nodeId: null,
      parentId: null,
      letterId: null,
      placeId: REG_A,
      confidential: false,
      values: {},
      system: {},
    };
    const ast: FormulaNode = { kind: 'literal', value: 42 };
    const repo = { listByHosts: vi.fn(async () => []) };
    const meta = {
      snapshot: vi.fn(async () => ({
        byId: new Map([[FIELD_BOOL, { id: FIELD_BOOL, type: 'number', settings: {} }]]),
        byNumber: new Map(),
        bindingFormulas: new Map([[REG_A, [{ definitionId: FIELD_BOOL, ast }]]]),
      })),
    };
    const context = {
      record: vi.fn(
        async (
          kind: string,
          id: string,
          actor: { id: string } | undefined,
          _tx: unknown,
          cache: { records: Map<string, Promise<FormulaRecordData | null>> },
          asHost = false,
        ) => {
          const key = `${kind}:${id}:${actor?.id ?? '-'}:${asHost ? 'h' : 's'}:-`;
          const hit = cache.records.get(key);
          if (hit) return hit;
          return recordFn();
        },
      ),
      build: vi.fn(async () => ({
        resolver: {},
        host: prefetched,
        depKeys: [],
        overflowed: false,
        placeFormula: () => null,
      })),
    };
    const engine = { evaluate: vi.fn(() => ({ value: 42, error: null })) };
    const values = { materialize: vi.fn(async (_def: unknown, v: unknown) => v) };

    const service = new FormulaCellsService(
      repo as never,
      meta as never,
      context as never,
      values as never,
      engine as never,
    );
    const states = await service.stateFor(
      'registry_row',
      [HOST_1],
      undefined,
      new Map([[HOST_1, REG_A]]),
      ACTOR,
      new Map([[HOST_1, prefetched]]),
    );

    expect(recordFn).not.toHaveBeenCalled();
    expect(states.get(HOST_1)?.values[FIELD_BOOL]).toBe(42);
  });

  it('findBindingTargetsForChange(registryId) матчит формулы с ref_field типа registry_row', async () => {
    const ast: FormulaNode = {
      kind: 'field',
      source: { kind: 'ref_field', field: 10 },
      number: 20,
    };
    const meta = {
      snapshot: vi.fn(async () => ({
        byNumber: new Map([
          [10, { id: 'f-ref', type: 'registry_row', settings: { registryId: REG_A } }],
        ]),
        allBindingFormulas: [
          { targetKind: 'process_type', targetId: 'pt-1', definitionId: 'd-1', ast },
        ],
      })),
    };
    const engine = {
      extractDeps: vi.fn(() => [{ kind: 'ref', refField: 10, number: 20 }]),
    };
    const targets = await findBindingTargetsForChange(
      { meta: meta as never, engine: engine as never },
      { targetKind: 'process_type', registryId: REG_A },
    );
    expect(targets).toEqual([{ targetKind: 'process_type', targetId: 'pt-1' }]);
  });

  it('registryRowAttrNumbers возвращает номера полей registry_row конкретного реестра', async () => {
    const meta = {
      snapshot: vi.fn(async () => ({
        byId: new Map([
          ['a', { id: 'a', number: 10, type: 'registry_row', settings: { registryId: REG_A } }],
          ['b', { id: 'b', number: 11, type: 'registry_row', settings: { registryId: 'other' } }],
          ['c', { id: 'c', number: 12, type: 'text', settings: {} }],
        ]),
      })),
    };
    const service = new FormulaCellsService(
      {} as never,
      meta as never,
      {} as never,
      {} as never,
      {} as never,
    );
    expect(await service.registryRowAttrNumbers(REG_A)).toEqual([10]);
  });

  it('findBindingTargetsForChange(sourceKind: registry_lookup) матчит только ВПР', async () => {
    const ast: FormulaNode = { kind: 'literal', value: 1 };
    const meta = {
      snapshot: vi.fn(async () => ({
        byNumber: new Map(),
        allBindingFormulas: [
          { targetKind: 'process_type', targetId: 'pt-vpr', definitionId: 'd-1', ast },
        ],
      })),
    };
    const engine = {
      extractDeps: vi.fn(() => [{ kind: 'registry_lookup', registryId: REG_A }]),
    };
    const targets = await findBindingTargetsForChange(
      { meta: meta as never, engine: engine as never },
      { targetKind: 'process_type', sourceKind: 'registry_lookup' },
    );
    expect(targets).toEqual([{ targetKind: 'process_type', targetId: 'pt-vpr' }]);
  });
});
