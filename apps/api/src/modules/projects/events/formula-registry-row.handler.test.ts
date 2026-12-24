import { describe, expect, it, vi } from 'vitest';
import { REGISTRY_EVENTS } from '@nodus/contracts';

import {
  ProjectFormulaRegistryCreatedHandler,
  ProjectFormulaRegistryDeletedHandler,
  ProjectFormulaRegistryRunner,
  ProjectFormulaRegistryUpdatedHandler,
} from './formula-registry-source.handler.js';

const REG_ID = '00000000-0000-4000-8000-000000000911';
const PROJ_ID = '00000000-0000-4000-8000-000000000912';
const NODE_ID = '00000000-0000-4000-8000-000000000913';
const PTYPE_ID = '00000000-0000-4000-8000-000000000914';
const NK_ID = '00000000-0000-4000-8000-000000000915';

function setupRowRunner() {
  const tx = {
    project: { findMany: vi.fn(async () => [{ id: PROJ_ID, typeId: PTYPE_ID }]) },
    projectNode: {
      findMany: vi.fn(async () => [{ id: NODE_ID, projectId: PROJ_ID, kindId: NK_ID }]),
    },
    $queryRaw: vi.fn(async () => [
      { id: PROJ_ID, projectId: PROJ_ID, typeId: PTYPE_ID, kindId: NK_ID },
    ]),
  };
  const txRunner = {
    run: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)),
    read: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)),
  };
  const formulas = {
    recalcProjectCells: vi.fn(async () => undefined),
    recalcNodes: vi.fn(async () => undefined),
    materializeBindings: vi.fn(async () => undefined),
  };
  const nodes = {
    listByIds: vi.fn<(ids: readonly string[]) => Promise<{ id: string; projectId: string }[]>>(
      async () => [{ id: NODE_ID, projectId: PROJ_ID }],
    ),
  };
  const cells = {
    dependentCellsByDepKey: vi.fn<
      (
        key: string,
      ) => Promise<{ cellId: string; hostKind: string; hostId: string; fieldId: string }[]>
    >(async () => [{ cellId: 'c1', hostKind: 'project', hostId: PROJ_ID, fieldId: 'f1' }]),
    dependentCellsByDepPrefix: vi.fn(async () => [
      { cellId: 'c1', hostKind: 'project', hostId: PROJ_ID, fieldId: 'f1' },
      { cellId: 'c2', hostKind: 'node', hostId: NODE_ID, fieldId: 'f2' },
    ]),
  };
  const logger = { setContext: vi.fn(), debug: vi.fn(), warn: vi.fn() };
  const runner = new ProjectFormulaRegistryRunner(
    txRunner as never,
    formulas as never,
    nodes as never,
    cells as never,
    logger as never,
  );
  return { runner, formulas, txRunner, cells, nodes };
}

describe('ProjectFormulaRegistry row handlers (Created / Updated / Deleted)', () => {
  it('ROW_CREATED / ROW_UPDATED / ROW_DELETED работают через enqueueOrRun и батчатся по 20 хостов', async () => {
    const ROW_ID = '00000000-0000-4000-8000-000000000950';
    const queue = { isReady: vi.fn(() => true), enqueue: vi.fn(async () => undefined) };
    const queuedRunner = new ProjectFormulaRegistryRunner(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { setContext: vi.fn(), debug: vi.fn(), warn: vi.fn() } as never,
      queue as never,
    );
    const createdHandler = new ProjectFormulaRegistryCreatedHandler(queuedRunner);
    const updatedHandler = new ProjectFormulaRegistryUpdatedHandler(queuedRunner);
    const deletedHandler = new ProjectFormulaRegistryDeletedHandler(queuedRunner);

    await createdHandler.handle({
      id: 'e-c',
      type: REGISTRY_EVENTS.ROW_CREATED,
      actorId: 'u1',
      payload: {
        registryId: REG_ID,
        rowId: ROW_ID,
        projectId: PROJ_ID,
        nodeId: NODE_ID,
        taskId: null,
        letterId: null,
      },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    await updatedHandler.handle({
      id: 'e-u',
      type: REGISTRY_EVENTS.ROW_UPDATED,
      actorId: 'u1',
      payload: {
        registryId: REG_ID,
        rowId: ROW_ID,
        projectId: PROJ_ID,
        nodeId: NODE_ID,
        taskId: null,
        letterId: null,
        fields: ['customFields'],
      },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    await deletedHandler.handle({
      id: 'e-d',
      type: REGISTRY_EVENTS.ROW_DELETED,
      actorId: 'u1',
      payload: {
        registryId: REG_ID,
        rowId: ROW_ID,
        projectId: PROJ_ID,
        nodeId: NODE_ID,
        taskId: null,
        letterId: null,
      },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    expect(queue.enqueue).toHaveBeenCalledTimes(3);

    // Проверка inline-исполнения и батчинга PROJECT_FORMULA_HOST_BATCH = 20 (25 проектов + 25 папок = 4 транзакции).
    const { runner, formulas, txRunner, cells, nodes } = setupRowRunner();
    const manyProjectRefs = Array.from({ length: 25 }, (_, i) => ({
      cellId: `cp-${i}`,
      hostKind: 'project',
      hostId: `p-${String(i).padStart(2, '0')}`,
      fieldId: 'f1',
    }));
    const manyNodeRefs = Array.from({ length: 25 }, (_, i) => ({
      cellId: `cn-${i}`,
      hostKind: 'node',
      hostId: `n-${String(i).padStart(2, '0')}`,
      fieldId: 'f2',
    }));
    cells.dependentCellsByDepKey.mockImplementation(async (key: string) =>
      key === `registry:${REG_ID}` ? manyProjectRefs : [],
    );
    cells.dependentCellsByDepPrefix.mockResolvedValue(manyNodeRefs);
    nodes.listByIds.mockImplementation(async (ids: readonly string[]) =>
      ids.map((id) => ({ id, projectId: PROJ_ID })),
    );

    // ROW_CREATED не читает ссылки конкретной строки (dependentCellsByDepPrefix не вызывается).
    await new ProjectFormulaRegistryCreatedHandler(runner).handle({
      id: 'e-c2',
      type: REGISTRY_EVENTS.ROW_CREATED,
      actorId: 'u1',
      payload: {
        registryId: REG_ID,
        rowId: ROW_ID,
        projectId: PROJ_ID,
        nodeId: NODE_ID,
        taskId: null,
        letterId: null,
      },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    expect(cells.dependentCellsByDepPrefix).not.toHaveBeenCalled();
    expect(txRunner.run).toHaveBeenCalledTimes(2);
    expect(formulas.recalcProjectCells).toHaveBeenCalledTimes(25);

    txRunner.run.mockClear();
    formulas.recalcProjectCells.mockClear();
    formulas.recalcNodes.mockClear();

    await new ProjectFormulaRegistryUpdatedHandler(runner).handle({
      id: 'e-u2',
      type: REGISTRY_EVENTS.ROW_UPDATED,
      actorId: 'u1',
      payload: {
        registryId: REG_ID,
        rowId: ROW_ID,
        projectId: PROJ_ID,
        nodeId: NODE_ID,
        taskId: null,
        letterId: null,
        fields: ['customFields'],
      },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    expect(cells.dependentCellsByDepPrefix).toHaveBeenCalledWith(`v:registry_row:${ROW_ID}:`);
    expect(cells.dependentCellsByDepKey).toHaveBeenCalledWith(`system:registry_row:${ROW_ID}`);
    expect(txRunner.run).toHaveBeenCalledTimes(4);
    expect(formulas.recalcProjectCells).toHaveBeenCalledTimes(25);
    expect(formulas.recalcNodes).toHaveBeenCalledTimes(2);
  });
});
