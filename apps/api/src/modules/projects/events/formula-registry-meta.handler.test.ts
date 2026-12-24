import { describe, expect, it, vi } from 'vitest';
import { PROJECT_EVENTS, REGISTRY_EVENTS, TASK_EVENTS, WORKFLOW_EVENTS } from '@nodus/contracts';

import { materializeProjectHostBindings } from '../project-binding-materialize.js';
import { writeProjectHostBucket } from '../project-formula-recalc.helpers.js';
import { ProjectFormulaRecalcService } from '../project-formula-recalc.service.js';
import {
  ProjectFormulaRegistryMetaHandler,
  ProjectFormulaRegistryRunner,
  ProjectFormulaTypeVisibilityHandler,
} from './formula-registry-source.handler.js';

const REG_ID = '00000000-0000-4000-8000-000000000911';
const PROJ_ID = '00000000-0000-4000-8000-000000000912';
const NODE_ID = '00000000-0000-4000-8000-000000000913';
const PTYPE_ID = '00000000-0000-4000-8000-000000000914';
const NK_ID = '00000000-0000-4000-8000-000000000915';

function setup() {
  const tx = {
    project: {
      findMany: vi.fn(async () => [{ id: PROJ_ID, typeId: PTYPE_ID }]),
    },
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
    bindingTargetsForChange: vi.fn(async ({ targetKind }: { targetKind: string }) =>
      targetKind === 'project_type'
        ? [{ targetKind, targetId: PTYPE_ID }]
        : [{ targetKind, targetId: NK_ID }],
    ),
  };
  const logger = { setContext: vi.fn(), debug: vi.fn(), warn: vi.fn() };
  const runner = new ProjectFormulaRegistryRunner(
    txRunner as never,
    formulas as never,
    nodes as never,
    cells as never,
    logger as never,
  );
  return { runner, formulas, logger, txRunner, cells, nodes };
}

/** Unit-тесты пересчёта формул проектов/папок и поштучного SAVEPOINT-fallback записи. */
describe('ProjectFormulaRegistryMetaHandler, TypeVisibilityHandler & writeProjectHostBucket', () => {
  it('обрабатывает смену доступа/архивацию реестра и смену taskVisibility типа задач', async () => {
    const { runner, formulas } = setup();
    const meta = new ProjectFormulaRegistryMetaHandler(runner);
    const vis = new ProjectFormulaTypeVisibilityHandler(runner);

    await meta.handle({
      id: 'e1',
      type: REGISTRY_EVENTS.UPDATED,
      actorId: 'u1',
      payload: { registryId: REG_ID, fields: ['accessJson'] },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    expect(formulas.recalcProjectCells).toHaveBeenCalledWith(
      expect.anything(),
      'u1',
      PROJ_ID,
      [],
      1,
    );
    expect(formulas.recalcNodes).toHaveBeenCalledWith(
      expect.anything(),
      'u1',
      PROJ_ID,
      [NODE_ID],
      1,
    );
    expect(formulas.materializeBindings).toHaveBeenCalledTimes(2);

    formulas.recalcProjectCells.mockClear();
    await vis.handle({
      id: 'e2',
      type: WORKFLOW_EVENTS.TYPE_UPDATED,
      actorId: 'u1',
      payload: { fields: ['config.access'] },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    expect(formulas.recalcProjectCells).toHaveBeenCalledTimes(1);
  });

  it('writeProjectHostBucket откатывается на поштучный SAVEPOINT при ошибке батча и пробрасывает 40P01', async () => {
    const logger = { debug: vi.fn() };
    const writer = {
      writeProjectBatch: vi
        .fn()
        .mockRejectedValueOnce(new Error('constraint'))
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('bad field')),
      writeNodeBatch: vi.fn().mockRejectedValueOnce({ code: '40P01' }),
    };
    const failed = await writeProjectHostBucket(
      writer as never,
      logger as never,
      {} as never,
      'u1',
      {
        hostKind: 'project',
        hostId: PROJ_ID,
        targetProjectId: PROJ_ID,
        patch: { f1: 1, f2: 2 },
        changed: [
          { fieldId: 'f1', value: 1 },
          { fieldId: 'f2', value: 2 },
        ],
      },
    );
    expect([...failed]).toEqual(['f2']);

    await expect(
      writeProjectHostBucket(writer as never, logger as never, {} as never, 'u1', {
        hostKind: 'node',
        hostId: NODE_ID,
        targetProjectId: PROJ_ID,
        patch: { f1: 1 },
        changed: [{ fieldId: 'f1', value: 1 }],
      }),
    ).rejects.toMatchObject({ code: '40P01' });
  });

  it('materializeProjectHostBindings берёт lockProject ДО computeBindingValues и пишет батчем', async () => {
    const order: string[] = [];
    const writer = {
      lockProject: vi.fn(async () => {
        order.push('lock');
        return true;
      }),
      writeProjectBatch: vi.fn(async () => {
        order.push('writeBatch');
      }),
    };
    const cells = {
      computeBindingValues: vi.fn(async () => {
        order.push('compute');
        return { values: { f1: 10, f2: 20 }, changedFields: ['f1', 'f2'] };
      }),
    };
    await materializeProjectHostBindings({
      tx: {} as never,
      cells: cells as never,
      writer: writer as never,
      hostKind: 'project',
      projectId: PROJ_ID,
      hostId: PROJ_ID,
      actorId: 'u1',
    });
    expect(order).toEqual(['lock', 'compute', 'writeBatch']);
  });

  it('recalcProjectCells при кросс-проектной ссылке блокирует проекты по порядку и пишет в проект-получатель', async () => {
    const PROJ_B = '00000000-0000-4000-8000-000000000999';
    const locked: string[] = [];
    const writer = {
      lockProject: vi.fn(async (_tx: unknown, pid: string) => {
        locked.push(pid);
        return true;
      }),
      writeProjectBatch: vi.fn(async () => undefined),
    };
    const events = { emitChanged: vi.fn(async () => undefined) };
    const cells = {
      dependentCellsByValues: vi.fn(async () => [
        { cellId: 'c-b', hostKind: 'project', hostId: PROJ_B, fieldId: 'f1' },
      ]),
      cellsForHost: vi.fn(async () => []),
      recalc: vi.fn(async () => ({
        value: 77,
        error: null,
        changed: true,
        errorChanged: true,
        silent: false,
      })),
    };
    const service = new ProjectFormulaRecalcService(
      { listByIds: vi.fn(async () => []) } as never,
      writer as never,
      events as never,
      cells as never,
      { setContext: vi.fn(), debug: vi.fn(), warn: vi.fn() } as never,
    );
    await service.recalcProjectCells({} as never, 'u1', PROJ_ID, [1], 1);
    expect(locked).toEqual([PROJ_ID, PROJ_B]);
    expect(writer.writeProjectBatch).toHaveBeenCalledWith(
      expect.anything(),
      'u1',
      PROJ_B,
      { f1: 77 },
      { formulaWrite: true, formulaDepth: 1 },
    );
    expect(events.emitChanged).toHaveBeenCalledWith(
      expect.anything(),
      'u1',
      'project',
      PROJ_B,
      PROJ_B,
      'f1',
      false,
    );
  });

  it('enqueueOrRun поддерживает TYPE_CHANGED и PROJECT_EVENTS.UPDATED (visibility) и ставит в BullMQ', async () => {
    const { runner, formulas } = setup();
    await runner.processQueuedEvent({
      id: 'e-task',
      type: TASK_EVENTS.UPDATED,
      actorId: 'u1',
      payload: { taskId: '00000000-0000-4000-8000-000000000988', fields: ['confidential'] },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    await runner.processQueuedEvent({
      id: 'e-type',
      type: TASK_EVENTS.TYPE_CHANGED,
      actorId: 'u1',
      payload: { taskId: '00000000-0000-4000-8000-000000000988' },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    await runner.processQueuedEvent({
      id: 'e-proj',
      type: PROJECT_EVENTS.UPDATED,
      actorId: 'u1',
      payload: { projectId: PROJ_ID, fields: ['visibility'] },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    expect(formulas.materializeBindings).toHaveBeenCalledTimes(6);

    const queue = { isReady: vi.fn(() => true), enqueue: vi.fn(async () => undefined) };
    const queuedRunner = new ProjectFormulaRegistryRunner(
      {} as never,
      formulas as never,
      {} as never,
      {} as never,
      { setContext: vi.fn(), debug: vi.fn(), warn: vi.fn() } as never,
      queue as never,
    );
    await queuedRunner.enqueueOrRun({
      id: 'e-q',
      type: REGISTRY_EVENTS.ARCHIVED,
      actorId: null,
      payload: { registryId: REG_ID },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    expect(queue.enqueue).toHaveBeenCalledTimes(1);
  });
});
