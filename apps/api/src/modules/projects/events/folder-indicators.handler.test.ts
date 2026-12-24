import { describe, expect, it, vi } from 'vitest';
import { PROJECT_EVENTS, REGISTRY_EVENTS, TASK_EVENTS, WORKFLOW_EVENTS } from '@nodus/contracts';

import {
  FolderIndicatorsEventRunner,
  NodeKindChangedFolderIndicatorsHandler,
  RegistryRowCreatedFolderIndicatorsHandler,
  TaskAssignedFolderIndicatorsHandler,
  TaskCreatedFolderIndicatorsHandler,
  TaskDeletedFolderIndicatorsHandler,
  TaskStageChangedFolderIndicatorsHandler,
  TaskUpdatedFolderIndicatorsHandler,
  WorkflowPublishedFolderIndicatorsHandler,
} from './folder-indicators.handler.js';

const P1 = '10000000-0000-4000-8000-000000000001';
const N1 = '20000000-0000-4000-8000-000000000001';
const N2 = '20000000-0000-4000-8000-000000000002';
const K1 = '30000000-0000-4000-8000-000000000001';
const T1 = '40000000-0000-4000-8000-000000000001';
const R1 = '50000000-0000-4000-8000-000000000001';
const ROW1 = '50000000-0000-4000-8000-000000000002';
const U1 = '60000000-0000-4000-8000-000000000001';

function setup() {
  const nodes = {
    listByIds: vi.fn(async (ids: string[]) =>
      ids.map((id) => ({ id, projectId: P1, kindId: K1, indicatorValues: {} })),
    ),
    listByProject: vi.fn(async () => [{ id: N1, projectId: P1, kindId: K1, indicatorValues: {} }]),
  };
  const kinds = {
    list: vi.fn(async () => [
      {
        id: K1,
        indicators: [
          {
            id: '70000000-0000-4000-8000-000000000001',
            kind: 'summary',
            source: { kind: 'folder_tasks', typeIds: [] },
          },
          {
            id: '70000000-0000-4000-8000-000000000002',
            kind: 'summary',
            source: { kind: 'registry_rows', registryId: R1 },
          },
        ],
      },
    ]),
  };
  const stageData = { stages: new Map() };
  const recalc = {
    prefetchStageData: vi.fn(async () => stageData),
    recalcNodes: vi.fn(async () => void 0),
  };
  const worker = { enqueueKindRecalc: vi.fn(async () => void 0) };
  const taskValues = {
    conditionTasks: vi.fn(async () => ({ records: [{ id: T1, nodeId: N1 }], overflowed: false })),
  };
  const txRunner = { run: vi.fn((fn: (tx: unknown) => unknown) => fn({})) };
  const runner = new FolderIndicatorsEventRunner(
    txRunner as never,
    nodes as never,
    kinds as never,
    recalc as never,
    worker as never,
    taskValues as never,
  );
  return { runner, nodes, kinds, recalc, worker, txRunner, stageData };
}

describe('FolderIndicatorsEventRunner & event handlers (#865)', () => {
  it('task.updated при переносе между папками пересчитывает ОБЕ папки (N1 и N2) с передачей stageData', async () => {
    const { runner, recalc, stageData } = setup();
    const handler = new TaskUpdatedFolderIndicatorsHandler(runner);
    await handler.handle({
      type: TASK_EVENTS.UPDATED,
      actorId: U1,
      payload: {
        taskId: T1,
        number: 1,
        audience: [],
        fields: ['nodeId'],
        nodeId: N2,
        previousNodeId: N1,
      },
    } as never);
    expect(recalc.prefetchStageData).toHaveBeenCalledTimes(1);
    expect(recalc.recalcNodes).toHaveBeenCalledWith(
      expect.anything(),
      P1,
      expect.arrayContaining([N1, N2]),
      U1,
      stageData,
    );
  });

  it('task.created, task.stage_changed, task.assigned, task.deleted и registry.row_created триггерят пересчёт', async () => {
    const { runner, recalc } = setup();
    await new TaskCreatedFolderIndicatorsHandler(runner).handle({
      type: TASK_EVENTS.CREATED,
      actorId: U1,
      payload: {
        taskId: T1,
        number: 1,
        audience: [],
        title: 'A',
        creatorId: U1,
        assigneeId: U1,
        coexecutorIds: [],
        observerIds: [],
        projectId: P1,
        parentId: null,
        nodeId: N1,
        source: 'manual',
        sourceId: null,
      },
    } as never);
    await new TaskStageChangedFolderIndicatorsHandler(runner).handle({
      type: TASK_EVENTS.STAGE_CHANGED,
      actorId: U1,
      payload: { taskId: T1, number: 1, audience: [] },
    } as never);
    await new TaskAssignedFolderIndicatorsHandler(runner).handle({
      type: TASK_EVENTS.ASSIGNED,
      actorId: U1,
      payload: { taskId: T1, number: 1, audience: [] },
    } as never);
    await new TaskDeletedFolderIndicatorsHandler(runner).handle({
      type: TASK_EVENTS.DELETED,
      actorId: U1,
      payload: { taskId: T1, number: 1, audience: [], projectId: P1, nodeId: N1 },
    } as never);
    await new RegistryRowCreatedFolderIndicatorsHandler(runner).handle({
      type: REGISTRY_EVENTS.ROW_CREATED,
      actorId: U1,
      payload: {
        registryId: R1,
        rowId: ROW1,
        projectId: P1,
        nodeId: N1,
        taskId: null,
        letterId: null,
      },
    } as never);
    expect(recalc.recalcNodes).toHaveBeenCalledTimes(5);
  });

  it('node_kind_changed (indicators) и workflow.published (task) ставят фоновый пересчёт в воркер', async () => {
    const { runner, worker } = setup();
    await new NodeKindChangedFolderIndicatorsHandler(runner).handle({
      type: PROJECT_EVENTS.NODE_KIND_CHANGED,
      actorId: U1,
      payload: { kindId: K1, change: 'updated', fields: ['indicators'] },
    } as never);
    await new WorkflowPublishedFolderIndicatorsHandler(runner).handle({
      type: WORKFLOW_EVENTS.PUBLISHED,
      actorId: U1,
      payload: { category: 'task' },
    } as never);
    expect(worker.enqueueKindRecalc).toHaveBeenCalledTimes(2);
    expect(worker.enqueueKindRecalc).toHaveBeenCalledWith(K1, U1);
  });

  it('recalcForRegistryRow при nodeId === null делает ранний выход без скана проекта и пересчёта', async () => {
    const { runner, nodes, kinds, recalc } = setup();
    await runner.recalcForRegistryRow(R1, null, P1, U1);
    await new RegistryRowCreatedFolderIndicatorsHandler(runner).handle({
      type: REGISTRY_EVENTS.ROW_CREATED,
      actorId: U1,
      payload: {
        registryId: R1,
        rowId: ROW1,
        projectId: P1,
        nodeId: null,
        taskId: null,
        letterId: null,
      },
    } as never);
    expect(nodes.listByIds).not.toHaveBeenCalled();
    expect(kinds.list).not.toHaveBeenCalled();
    expect(recalc.recalcNodes).not.toHaveBeenCalled();
  });

  it('recalcNodeIds чанкует пересчёт по 20 папок и передаёт prefetched stageData в каждый чанк', async () => {
    const { runner, recalc, txRunner, stageData } = setup();
    const manyIds = Array.from({ length: 45 }, (_, i) => `node-${String(i).padStart(2, '0')}`);
    await runner.recalcNodeIds(manyIds, U1);
    expect(recalc.prefetchStageData).toHaveBeenCalledTimes(1);
    expect(txRunner.run).toHaveBeenCalledTimes(3);
    expect(recalc.recalcNodes).toHaveBeenCalledTimes(3);
    expect(recalc.recalcNodes).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      P1,
      manyIds.slice(0, 20),
      U1,
      stageData,
    );
    expect(recalc.recalcNodes).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      P1,
      manyIds.slice(20, 40),
      U1,
      stageData,
    );
    expect(recalc.recalcNodes).toHaveBeenNthCalledWith(
      3,
      expect.anything(),
      P1,
      manyIds.slice(40, 45),
      U1,
      stageData,
    );
  });
});
