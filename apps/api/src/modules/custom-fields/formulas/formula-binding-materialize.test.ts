import { describe, expect, it, vi } from 'vitest';
import type { FormulaNode } from '@nodus/contracts';

import {
  computeBindingValues,
  findBindingTargetsForChange,
} from './formula-binding-materialize.js';
import { isSlotOverflowed } from './formula-context.helpers.js';
import { preloadRegistryLookups } from './formula-context.registries.js';
import { createFormulaCache } from './formula-context.service.js';
import { applyTypeFormulas } from './formula-type-formulas.js';
import { FormulaValuesService } from './formula-values.service.js';

const HOST_ID = '21000000-0000-4000-8000-000000000001';
const REG_ID = '41000000-0000-4000-8000-000000000001';
const REF_REG_ID = '42000000-0000-4000-8000-000000000002';
const FIELD_A = '35560000-0000-4000-8000-000000000001';
const FIELD_B = '35560000-0000-4000-8000-000000000002';

const AST_A: FormulaNode = { kind: 'literal', value: 10 };
const AST_B: FormulaNode = {
  kind: 'op',
  op: 'mul',
  args: [
    { kind: 'field', source: { kind: 'self' }, number: 1 },
    { kind: 'literal', value: 2 },
  ],
};

describe('Материализация формул привязки и оптимизации (BIZ-08, PERF-02, BIZ-12)', () => {
  it('BIZ-08: вычисляет цепочку зависимых формул привязки в топологическом порядке и идемпотентен', async () => {
    const snapshot = {
      meta: { byNumber: new Map() },
      byNumber: new Map([
        [1, { id: FIELD_A, number: 1, type: 'number', settings: {} }],
        [2, { id: FIELD_B, number: 2, type: 'number', settings: {} }],
      ]),
      byId: new Map([
        [FIELD_A, { id: FIELD_A, number: 1, type: 'number', settings: {} }],
        [FIELD_B, { id: FIELD_B, number: 2, type: 'number', settings: {} }],
      ]),
      // Специально кладём FIELD_B (зависит от A) раньше FIELD_A
      bindingFormulas: new Map([
        [
          REG_ID,
          [
            { definitionId: FIELD_B, targetKind: 'registry_kind', targetId: REG_ID, ast: AST_B },
            { definitionId: FIELD_A, targetKind: 'registry_kind', targetId: REG_ID, ast: AST_A },
          ],
        ],
      ]),
      allBindingFormulas: [
        { definitionId: FIELD_B, targetKind: 'registry_kind', targetId: REG_ID, ast: AST_B },
        { definitionId: FIELD_A, targetKind: 'registry_kind', targetId: REG_ID, ast: AST_A },
      ],
    };

    const hostData = {
      kind: 'registry_row' as const,
      id: HOST_ID,
      projectId: null,
      nodeId: null,
      parentId: null,
      letterId: null,
      placeId: REG_ID,
      confidential: false,
      values: {} as Record<string, unknown>,
      system: {},
    };

    const engine = {
      extractDeps: vi.fn((ast: FormulaNode) =>
        ast === AST_B ? [{ kind: 'value', number: 1 }] : [],
      ),
      evaluate: vi.fn(
        (
          ast: FormulaNode,
          resolver: { single: (s: { kind: string }) => { value: (n: number) => unknown } },
        ) => {
          if (ast === AST_A) return { value: 10, error: null };
          const aVal = resolver.single({ kind: 'self' }).value(1);
          return { value: typeof aVal === 'number' ? aVal * 2 : null, error: null };
        },
      ),
    };

    const context = {
      record: vi.fn(async () => hostData),
      build: vi.fn(async ({ hostData: override }: { hostData?: typeof hostData }) => {
        const vals = (override ?? hostData).values;
        return {
          host: override ?? hostData,
          overflowed: false,
          overflowedSources: new Set<string>(),
          resolver: {
            single: () => ({
              value: (n: number) => (n === 1 ? vals[FIELD_A] : vals[FIELD_B]),
              system: () => undefined,
            }),
          },
        };
      }),
    };

    const deps = {
      repo: { listByHost: vi.fn(async () => []) },
      meta: { snapshot: vi.fn(async () => snapshot) },
      context,
      values: { materialize: vi.fn(async (_def: unknown, v: unknown) => v) },
      engine,
    };

    // Первый проход: материализуются обе колонки (10 и 20).
    const first = await computeBindingValues(deps as never, {} as never, 'registry_row', HOST_ID, {
      placeId: REG_ID,
    });
    expect(first.changedFields).toEqual([FIELD_A, FIELD_B]);
    expect(first.values).toEqual({ [FIELD_A]: 10, [FIELD_B]: 20 });

    // Повторный проход с уже записанными значениями: 0 изменений (идемпотентность).
    hostData.values = { [FIELD_A]: 10, [FIELD_B]: 20 };
    const second = await computeBindingValues(deps as never, {} as never, 'registry_row', HOST_ID, {
      placeId: REG_ID,
    });
    expect(second.changedFields).toEqual([]);
    expect(second.values).toEqual({});
  });

  it('BIZ-08: собственная ячейка formula_cells имеет приоритет и не перезаписывается формулой привязки', async () => {
    const snapshot = {
      meta: { byNumber: new Map() },
      byNumber: new Map(),
      byId: new Map([[FIELD_A, { id: FIELD_A, number: 1, type: 'number', settings: {} }]]),
      bindingFormulas: new Map([
        [
          REG_ID,
          [{ definitionId: FIELD_A, targetKind: 'registry_kind', targetId: REG_ID, ast: AST_A }],
        ],
      ]),
      allBindingFormulas: [],
    };
    const deps = {
      repo: { listByHost: vi.fn(async () => [{ fieldId: FIELD_A }]) },
      meta: { snapshot: vi.fn(async () => snapshot) },
      context: { record: vi.fn(async () => ({ placeId: REG_ID, values: {} })), build: vi.fn() },
      values: { materialize: vi.fn() },
      engine: { extractDeps: vi.fn(() => []), evaluate: vi.fn() },
    };
    const res = await computeBindingValues(deps as never, {} as never, 'registry_row', HOST_ID, {
      placeId: REG_ID,
    });
    expect(res.changedFields).toEqual([]);
    expect(deps.context.build).not.toHaveBeenCalled();
  });

  it('BIZ-08: findBindingTargetsForChange находит цели по definitionId, attrNumber и registryId', async () => {
    const snapshot = {
      allBindingFormulas: [
        { definitionId: FIELD_A, targetKind: 'registry_kind', targetId: REG_ID, ast: AST_A },
        { definitionId: FIELD_B, targetKind: 'process_type', targetId: 'type-1', ast: AST_B },
      ],
    };
    const engine = {
      extractDeps: vi.fn((ast: FormulaNode) =>
        ast === AST_A
          ? [{ kind: 'registry_lookup', registryId: REF_REG_ID, registryScope: 'all' }]
          : [{ kind: 'company', number: 77 }],
      ),
    };
    const meta = { snapshot: vi.fn(async () => snapshot) };

    const byReg = await findBindingTargetsForChange(
      { meta: meta as never, engine: engine as never },
      { targetKind: 'registry_kind', registryId: REF_REG_ID },
    );
    expect(byReg).toEqual([{ targetKind: 'registry_kind', targetId: REG_ID }]);

    const byAttr = await findBindingTargetsForChange(
      { meta: meta as never, engine: engine as never },
      { targetKind: 'process_type', attrNumber: 77 },
    );
    expect(byAttr).toEqual([{ targetKind: 'process_type', targetId: 'type-1' }]);
  });

  it('PERF-02: preloadRegistryLookups кэширует выборку ВПР scope=all на всю страницу', async () => {
    const rowsInScope = vi.fn(async () => [{ id: 'r1', values: {} }]);
    const sharedCache = createFormulaCache();
    const deps = [
      { kind: 'registry_lookup' as const, registryId: REF_REG_ID, registryScope: 'all' as const },
    ];

    await preloadRegistryLookups(
      { rowsInScope } as never,
      deps,
      'registry_row',
      { id: 'row-1', projectId: null, nodeId: null },
      { id: 'u1', permissions: [] },
      undefined,
      sharedCache,
    );
    await preloadRegistryLookups(
      { rowsInScope } as never,
      deps,
      'registry_row',
      { id: 'row-2', projectId: null, nodeId: null },
      { id: 'u1', permissions: [] },
      undefined,
      sharedCache,
    );
    expect(rowsInScope).toHaveBeenCalledTimes(1);
  });

  it('PERF-02: FormulaValuesService.materialize переиспользует кэш справочников и активности пользователей', async () => {
    const itemsOf = vi.fn(async () => [{ id: 'item-1', code: 'A', name: 'A', isActive: true }]);
    const filterActiveUserIds = vi.fn(async (ids: string[]) => ids);
    const service = new FormulaValuesService(
      { itemsOf } as never,
      { filterActiveUserIds } as never,
    );
    const cache = createFormulaCache();

    const enumDef = { type: 'enum' as const, settings: { dictionaryId: 'dict-1' } };
    expect(await service.materialize(enumDef, 'A', undefined, cache)).toBe('item-1');
    expect(await service.materialize(enumDef, 'A', undefined, cache)).toBe('item-1');
    expect(itemsOf).toHaveBeenCalledTimes(1);

    const userDef = { type: 'user' as const, settings: {} };
    const uid = '11111111-1111-4111-8111-111111111111';
    expect(await service.materialize(userDef, uid, undefined, cache)).toBe(uid);
    expect(await service.materialize(userDef, uid, undefined, cache)).toBe(uid);
    expect(filterActiveUserIds).toHaveBeenCalledTimes(1);
  });

  it('BIZ-12: переполнение selection_limit в одном ВПР не роняет соседнюю независимую формулу', async () => {
    const overflowedSources = new Set([`registry_lookup:${REF_REG_ID}:all`]);
    expect(
      isSlotOverflowed(
        [{ kind: 'registry_lookup', registryId: REF_REG_ID, registryScope: 'all' }],
        overflowedSources,
      ),
    ).toBe(true);
    expect(isSlotOverflowed([{ kind: 'value', number: 1 }], overflowedSources)).toBe(false);

    const result = new Map();
    await applyTypeFormulas({
      hostKind: 'registry_row',
      hostIds: [HOST_ID],
      snapshot: {
        meta: { byNumber: new Map() },
        byNumber: new Map(),
        byId: new Map([
          [FIELD_A, { id: FIELD_A, number: 1, type: 'number', settings: {} }],
          [FIELD_B, { id: FIELD_B, number: 2, type: 'number', settings: {} }],
        ]),
        bindingFormulas: new Map([
          [
            REG_ID,
            [
              { definitionId: FIELD_A, targetKind: 'registry_kind', targetId: REG_ID, ast: AST_A },
              { definitionId: FIELD_B, targetKind: 'registry_kind', targetId: REG_ID, ast: AST_B },
            ],
          ],
        ]),
      } as never,
      ownByHost: new Map(),
      result,
      cache: createFormulaCache(),
      context: {
        record: vi.fn(async () => ({ placeId: REG_ID, values: {} })),
        build: vi.fn(async () => ({
          resolver: {},
          overflowed: true,
          overflowedSources,
        })),
      } as never,
      engine: {
        evaluate: vi.fn(() => ({ value: 42, error: null })),
        extractDeps: vi.fn((ast: FormulaNode) =>
          ast === AST_A
            ? [{ kind: 'registry_lookup', registryId: REF_REG_ID, registryScope: 'all' }]
            : [{ kind: 'value', number: 1 }],
        ),
      } as never,
      values: { materialize: vi.fn(async (_d: unknown, v: unknown) => v) } as never,
    });

    const hostState = result.get(HOST_ID);
    expect(hostState?.formulas[FIELD_A]?.error?.code).toBe('selection_limit');
    expect(hostState?.values[FIELD_A]).toBeUndefined();
    expect(hostState?.formulas[FIELD_B]).toEqual({ origin: 'type' });
    expect(hostState?.values[FIELD_B]).toBe(42);
  });
});
