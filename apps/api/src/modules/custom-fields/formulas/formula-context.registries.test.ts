import { describe, expect, it, vi } from 'vitest';
import { FORMULA_LIMITS, type FormulaNode } from '@nodus/contracts';
import type { FormulaDependency } from '@nodus/formula-engine';

import type { FormulaRecordData } from '../ports/record-values.port.js';
import type { RegistryFormulaValues } from '../../registries/ports/registry-formula-values.port.js';
import {
  folderChainOf,
  nearestFolderOf,
  preloadRegistryLookups,
  withOverride,
} from './formula-context.registries.js';
import { buildDepKeys } from './formula-dep-keys.js';
import type { FormulaRegistrySnapshot } from './formula-meta.service.js';
import { resolveRefSource } from './formula-ref.js';

const REG_ID = '00000000-0000-4000-8000-000000000401';
const HOST_ID = '00000000-0000-4000-8000-000000000402';
const PROJECT_ID = '00000000-0000-4000-8000-000000000403';
const NODE_ID = '00000000-0000-4000-8000-000000000404';
const PARENT_NODE_ID = '00000000-0000-4000-8000-000000000405';
const TARGET_ID = '00000000-0000-4000-8000-000000000406';
const FIELD_ID = '11111111-1111-4111-8111-111111111111';
const KIND_ID = '22222222-2222-4222-8222-222222222222';

/** Собирает минимальную запись формулы для тестов. */
function makeRecord(patch: Partial<FormulaRecordData> = {}): FormulaRecordData {
  return {
    kind: 'task',
    id: HOST_ID,
    values: {},
    system: { title: 'Запись' },
    projectId: PROJECT_ID,
    parentId: null,
    nodeId: NODE_ID,
    placeId: null,
    confidential: false,
    ...patch,
  };
}

describe('контекст формул для реестров и ссылок (#636)', () => {
  it('preloadRegistryLookups: загружает строки по рамке и дедуплицирует по ключу registryId:scope', async () => {
    const row = makeRecord({ kind: 'registry_row', id: TARGET_ID });
    const rowsInScope = vi.fn(async () => [row]);
    const port: RegistryFormulaValues = {
      record: vi.fn(async () => null),
      rowsInScope,
    };
    const deps: FormulaDependency[] = [
      { kind: 'value', number: 1 },
      { kind: 'registry_lookup', registryId: REG_ID, registryScope: 'project' },
      { kind: 'registry_lookup', registryId: REG_ID, registryScope: 'project' },
      { kind: 'registry_lookup', registryId: REG_ID },
    ];
    const actor = { id: 'u1', permissions: [] };
    const { cache, overflowed } = await preloadRegistryLookups(
      port,
      deps,
      'task',
      { id: HOST_ID, projectId: PROJECT_ID, nodeId: NODE_ID },
      actor,
      undefined,
    );

    expect(overflowed).toBe(false);
    expect(rowsInScope).toHaveBeenCalledTimes(2);
    expect(rowsInScope).toHaveBeenNthCalledWith(
      1,
      REG_ID,
      'project',
      { hostKind: 'task', hostId: HOST_ID, projectId: PROJECT_ID, nodeId: NODE_ID },
      { actor, limit: FORMULA_LIMITS.selection + 1 },
      undefined,
    );
    expect(rowsInScope).toHaveBeenNthCalledWith(
      2,
      REG_ID,
      'all',
      { hostKind: 'task', hostId: HOST_ID, projectId: PROJECT_ID, nodeId: NODE_ID },
      { actor, limit: FORMULA_LIMITS.selection + 1 },
      undefined,
    );
    expect(cache.get(`${REG_ID}:project`)).toEqual([row]);
    expect(cache.get(`${REG_ID}:all`)).toEqual([row]);

    // Переполнение (> FORMULA_LIMITS.selection) фиксируется флагом overflowed и обрезает кеш.
    const bigRows = Array.from({ length: FORMULA_LIMITS.selection + 1 }, (_, i) =>
      makeRecord({ kind: 'registry_row', id: `r-${i}` }),
    );
    rowsInScope.mockResolvedValueOnce(bigRows);
    const over = await preloadRegistryLookups(
      port,
      [{ kind: 'registry_lookup', registryId: REG_ID, registryScope: 'project' }],
      'task',
      { id: HOST_ID, projectId: PROJECT_ID, nodeId: NODE_ID },
      actor,
      undefined,
    );
    expect(over.overflowed).toBe(true);
    expect(over.cache.get(`${REG_ID}:project`)).toHaveLength(FORMULA_LIMITS.selection);

    const empty = await preloadRegistryLookups(
      undefined,
      deps,
      'task',
      { id: HOST_ID, projectId: PROJECT_ID, nodeId: NODE_ID },
      undefined,
      undefined,
    );
    expect(empty.cache.size).toBe(0);
    expect(empty.overflowed).toBe(false);
  });

  it('folderChainOf, nearestFolderOf и withOverride: обход дерева и подмена папки', () => {
    const root = makeRecord({ kind: 'node', id: PARENT_NODE_ID, parentId: null, placeId: KIND_ID });
    const child = makeRecord({
      kind: 'node',
      id: NODE_ID,
      parentId: PARENT_NODE_ID,
      placeId: KIND_ID,
    });
    const nodes = new Map<string, FormulaRecordData>([
      [PARENT_NODE_ID, root],
      [NODE_ID, child],
    ]);

    expect(folderChainOf('task', { parentId: null, nodeId: NODE_ID }, nodes, KIND_ID)).toEqual([
      root,
      child,
    ]);
    expect(nearestFolderOf('node', { id: NODE_ID, nodeId: null }, nodes, KIND_ID)).toEqual(child);
    expect(nearestFolderOf('task', { id: HOST_ID, nodeId: 'missing' }, nodes, KIND_ID)).toBeNull();

    const task = makeRecord({ id: HOST_ID, nodeId: NODE_ID });
    expect(withOverride(task, { taskNode: { [HOST_ID]: PARENT_NODE_ID } }).nodeId).toBe(
      PARENT_NODE_ID,
    );
    expect(withOverride(task, undefined)).toBe(task);
  });

  it('resolveRefSource: разрешает общепортальную и проектную ссылку registry_row и проверяет проект цели', async () => {
    const snapshot = {
      byNumber: new Map([
        [10, { id: FIELD_ID, number: 10, type: 'registry_row' }],
        [11, { id: '33333333-3333-4333-8333-333333333333', number: 11, type: 'task' }],
      ]),
    } as unknown as FormulaRegistrySnapshot;

    const globalRow = makeRecord({ kind: 'registry_row', id: TARGET_ID, projectId: null });
    const otherProjectRow = makeRecord({
      kind: 'registry_row',
      id: TARGET_ID,
      projectId: 'other-proj',
    });
    const secretProject = makeRecord({ kind: 'project', id: PROJECT_ID, confidential: true });
    const taskTarget = makeRecord({ kind: 'task', id: TARGET_ID, projectId: PROJECT_ID });
    const regHost = makeRecord({
      kind: 'registry_row',
      id: HOST_ID,
      projectId: null,
      values: { [FIELD_ID]: TARGET_ID, '33333333-3333-4333-8333-333333333333': TARGET_ID },
    });

    const recordFn = vi.fn(async (kind: string) => {
      if (kind === 'registry_row') return globalRow;
      if (kind === 'task') return taskTarget;
      if (kind === 'project') return secretProject;
      return null;
    });
    const cache = { records: new Map(), nodes: new Map(), items: new Map() };

    await expect(
      resolveRefSource(regHost, 10, snapshot, undefined, cache, { record: recordFn }),
    ).resolves.toBe(globalRow);

    // Проектная строка реестра из чужого проекта без актора недоступна, с актором — доступна.
    recordFn.mockResolvedValueOnce(otherProjectRow);
    await expect(
      resolveRefSource(
        makeRecord({ values: { [FIELD_ID]: TARGET_ID } }),
        10,
        snapshot,
        undefined,
        cache,
        { record: recordFn },
      ),
    ).resolves.toBeNull();
    recordFn.mockResolvedValueOnce(otherProjectRow);
    await expect(
      resolveRefSource(
        makeRecord({ values: { [FIELD_ID]: TARGET_ID } }),
        10,
        snapshot,
        undefined,
        cache,
        { record: recordFn },
        { id: 'u1', permissions: [] },
      ),
    ).resolves.toBe(otherProjectRow);

    // Строка реестра без проекта с актором читает видимую задачу, но отсекает секретный проект.
    await expect(
      resolveRefSource(
        regHost,
        11,
        snapshot,
        undefined,
        cache,
        { record: recordFn },
        { id: 'u1', permissions: [] },
      ),
    ).resolves.toBeNull();
  });

  it('buildDepKeys: формирует ключи для ref, system(refField), selection и registry_lookup', () => {
    const snapshot = {
      byNumber: new Map([[10, { id: FIELD_ID, number: 10, type: 'registry_row' }]]),
    } as unknown as FormulaRegistrySnapshot;
    const host = makeRecord({ values: { [FIELD_ID]: TARGET_ID } });
    const node = makeRecord({ kind: 'node', id: NODE_ID, parentId: null });
    const relatedRow = makeRecord({ kind: 'task', id: '00000000-0000-4000-8000-000000000499' });

    const keys = buildDepKeys({
      host,
      hostKind: 'task',
      project: makeRecord({ kind: 'project', id: PROJECT_ID }),
      nodes: new Map([[NODE_ID, node]]),
      parent: null,
      related: new Map([['subtasks', [relatedRow]]]),
      asts: [] as FormulaNode[],
      deps: [
        { kind: 'ref', refField: 10, number: 5 },
        { kind: 'system', refField: 10, selection: true },
        { kind: 'selection', number: 7 },
        { kind: 'registry_lookup', registryId: REG_ID, number: 8 },
      ],
      snapshot,
    });

    expect(keys).toEqual(
      expect.arrayContaining([
        { key: `v:task:${HOST_ID}:10`, attrNumber: 10 },
        { key: `v:registry_row:${TARGET_ID}:5`, attrNumber: 5 },
        { key: `system:registry_row:${TARGET_ID}`, attrNumber: null },
        { key: `v:task:${relatedRow.id}:7`, attrNumber: 7 },
        { key: `v:node:${NODE_ID}:7`, attrNumber: 7 },
        { key: `registry:${REG_ID}`, attrNumber: null },
        { key: `registry:${REG_ID}:8`, attrNumber: 8 },
      ]),
    );
  });
});
