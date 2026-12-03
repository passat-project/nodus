import { describe, expect, it, vi } from 'vitest';
import { REGISTRY_EVENTS, type DomainEvent } from '@nodus/contracts';

import {
  ProjectFormulaRegistryCreatedHandler,
  ProjectFormulaRegistryDeletedHandler,
  ProjectFormulaRegistryRunner,
  ProjectFormulaRegistryUpdatedHandler,
} from './formula-registry-source.handler.js';

const REG_ID = '00000000-0000-4000-8000-000000000010';
const ROW_ID = '00000000-0000-4000-8000-000000000020';
const PROJ_1 = '00000000-0000-4000-8000-000000000031';
const PROJ_2 = '00000000-0000-4000-8000-000000000032';
const NODE_1 = '00000000-0000-4000-8000-000000000041';
const NODE_2 = '00000000-0000-4000-8000-000000000042';
const ACTOR_ID = '00000000-0000-4000-8000-000000000001';

/** Создаёт раннер и хендлеры пересчёта формул проектов и папок по событиям реестров (#636). */
function makeSuite() {
  const tx = { kind: 'tx' };
  const txRunner = { run: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)) };
  const formulas = {
    recalcProjectCells: vi.fn(async () => undefined),
    recalcNodes: vi.fn(async () => undefined),
  };
  const nodes = {
    listByIds: vi.fn(async () => [
      { id: NODE_1, projectId: PROJ_1 },
      { id: NODE_2, projectId: PROJ_1 },
    ]),
  };
  const cells = {
    dependentCellsByDepKey: vi.fn(async (key: string) => {
      if (key === `registry:${REG_ID}`) {
        return [
          { hostKind: 'project', hostId: PROJ_1 },
          { hostKind: 'node', hostId: NODE_1 },
          { hostKind: 'task', hostId: 'ignored-task' },
        ];
      }
      if (key === `system:registry_row:${ROW_ID}`) {
        return [{ hostKind: 'project', hostId: PROJ_2 }];
      }
      return [];
    }),
    dependentCellsByDepPrefix: vi.fn(async () => [{ hostKind: 'node', hostId: NODE_2 }]),
  };
  const logger = { setContext: vi.fn(), debug: vi.fn() };
  const runner = new ProjectFormulaRegistryRunner(
    txRunner as never,
    formulas as never,
    nodes as never,
    cells as never,
    logger as never,
  );
  return {
    runner,
    created: new ProjectFormulaRegistryCreatedHandler(runner),
    updated: new ProjectFormulaRegistryUpdatedHandler(runner),
    deleted: new ProjectFormulaRegistryDeletedHandler(runner),
    tx,
    txRunner,
    formulas,
    nodes,
    cells,
  };
}

function makeEvent(
  type: string,
  payload: Record<string, unknown>,
): DomainEvent<Record<string, unknown>> {
  return {
    id: 'evt-1',
    type,
    occurredAt: new Date().toISOString(),
    actorId: ACTOR_ID,
    aggregateType: 'registry_row',
    aggregateId: ROW_ID,
    payload,
  } as unknown as DomainEvent<Record<string, unknown>>;
}

describe('ProjectFormulaRegistryRunner & Handlers (#636)', () => {
  it('row_created: пересчитывает проекты и папки с ВПР без поиска ссылок на строку', async () => {
    const { created, cells, formulas, tx } = makeSuite();
    await created.handle(
      makeEvent(REGISTRY_EVENTS.ROW_CREATED, {
        registryId: REG_ID,
        rowId: ROW_ID,
        projectId: null,
        nodeId: null,
        taskId: null,
        letterId: null,
      }),
    );
    expect(cells.dependentCellsByDepKey).toHaveBeenCalledWith(`registry:${REG_ID}`);
    expect(cells.dependentCellsByDepPrefix).not.toHaveBeenCalled();
    expect(formulas.recalcProjectCells).toHaveBeenCalledWith(tx, ACTOR_ID, PROJ_1, [], 1);
    expect(formulas.recalcNodes).toHaveBeenCalledWith(tx, ACTOR_ID, PROJ_1, [NODE_1, NODE_2], 1);
  });

  it('row_updated и row_deleted: подхватывают зависимости ВПР, полей-ссылок и системных ссылок', async () => {
    const { updated, deleted, cells, formulas, tx } = makeSuite();
    await updated.handle(
      makeEvent(REGISTRY_EVENTS.ROW_UPDATED, {
        registryId: REG_ID,
        rowId: ROW_ID,
        projectId: null,
        nodeId: null,
        taskId: null,
        letterId: null,
        fields: ['cf.a'],
      }),
    );
    expect(cells.dependentCellsByDepPrefix).toHaveBeenCalledWith(`v:registry_row:${ROW_ID}:`);
    expect(cells.dependentCellsByDepKey).toHaveBeenCalledWith(`system:registry_row:${ROW_ID}`);
    expect(formulas.recalcProjectCells).toHaveBeenCalledWith(tx, ACTOR_ID, PROJ_1, [], 1);
    expect(formulas.recalcProjectCells).toHaveBeenCalledWith(tx, ACTOR_ID, PROJ_2, [], 1);

    await deleted.handle(
      makeEvent(REGISTRY_EVENTS.ROW_DELETED, {
        registryId: REG_ID,
        rowId: ROW_ID,
        projectId: null,
        nodeId: null,
        taskId: null,
        letterId: null,
      }),
    );
    expect(formulas.recalcNodes).toHaveBeenCalledTimes(2);
  });

  it('невалидный payload и пустой список зависимых хостов тихо пропускаются без транзакций', async () => {
    const { created, updated, deleted, cells, txRunner } = makeSuite();
    await created.handle(makeEvent(REGISTRY_EVENTS.ROW_CREATED, { bad: true }));
    await updated.handle(makeEvent(REGISTRY_EVENTS.ROW_UPDATED, { bad: true }));
    await deleted.handle(makeEvent(REGISTRY_EVENTS.ROW_DELETED, { bad: true }));
    expect(txRunner.run).not.toHaveBeenCalled();

    cells.dependentCellsByDepKey.mockResolvedValue([]);
    cells.dependentCellsByDepPrefix.mockResolvedValue([]);
    await created.handle(
      makeEvent(REGISTRY_EVENTS.ROW_CREATED, {
        registryId: REG_ID,
        rowId: ROW_ID,
        projectId: null,
        nodeId: null,
        taskId: null,
        letterId: null,
      }),
    );
    expect(txRunner.run).not.toHaveBeenCalled();
  });
});
