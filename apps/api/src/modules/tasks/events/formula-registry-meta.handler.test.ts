import { describe, expect, it, vi } from 'vitest';
import { PROJECT_EVENTS, REGISTRY_EVENTS, TASK_EVENTS, WORKFLOW_EVENTS } from '@nodus/contracts';

import {
  TaskFormulaRegistryMetaHandler,
  TaskFormulaRegistryRunner,
  TaskFormulaTypeVisibilityHandler,
} from './formula-registry-source.handler.js';
import { TaskTypeFormulaHandler } from './formula-lifecycle.handler.js';
import { TaskFormulaProjectSourceHandler } from './formula-source-recalc.handler.js';

const REG_ID = '00000000-0000-4000-8000-000000000921';
const TASK_ID = '00000000-0000-4000-8000-000000000922';
const TYPE_ID = '00000000-0000-4000-8000-000000000923';

function setup() {
  const tx = {
    task: {
      findMany: vi.fn(async () => [{ id: TASK_ID, typeId: TYPE_ID }]),
    },
    $queryRaw: vi.fn(async () => [{ id: TASK_ID, typeId: TYPE_ID }]),
  };
  const txRunner = {
    run: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)),
    read: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)),
  };
  const formulas = {
    recalcCells: vi.fn(async () => undefined),
    materializeBindings: vi.fn(async () => undefined),
  };
  const cells = {
    dependentCellsByDepKey: vi.fn(async () => [
      { cellId: 'c1', hostKind: 'task', hostId: TASK_ID, fieldId: 'f1' },
    ]),
    dependentCellsByDepPrefix: vi.fn(async () => [
      { cellId: 'c2', hostKind: 'task', hostId: TASK_ID, fieldId: 'f2' },
    ]),
    bindingTargetsForChange: vi.fn(async () => [{ targetKind: 'process_type', targetId: TYPE_ID }]),
  };
  const logger = { setContext: vi.fn(), debug: vi.fn(), warn: vi.fn() };
  const runner = new TaskFormulaRegistryRunner(
    txRunner as never,
    formulas as never,
    cells as never,
    logger as never,
  );
  return { runner, formulas };
}

/** Unit-тесты обработчиков смены доступа реестра и типа задач для формул задач. */
describe('TaskFormulaRegistryMetaHandler & TaskFormulaTypeVisibilityHandler', () => {
  it('пересчитывает задачи и материализует привязки при смене accessJson / архивации реестра', async () => {
    const { runner, formulas } = setup();
    const handler = new TaskFormulaRegistryMetaHandler(runner);

    await handler.handle({
      id: 'e0',
      type: REGISTRY_EVENTS.UPDATED,
      actorId: 'u1',
      payload: { registryId: REG_ID, fields: ['name'] },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    expect(formulas.recalcCells).not.toHaveBeenCalled();

    await handler.handle({
      id: 'e1',
      type: REGISTRY_EVENTS.UPDATED,
      actorId: 'u1',
      payload: { registryId: REG_ID, fields: ['accessJson'] },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    expect(formulas.recalcCells).toHaveBeenCalledTimes(1);
    expect(formulas.materializeBindings).toHaveBeenCalledWith(expect.anything(), 'u1', TASK_ID, {
      placeId: TYPE_ID,
    });

    formulas.recalcCells.mockClear();
    await handler.handle({
      id: 'e2',
      type: REGISTRY_EVENTS.ARCHIVED,
      actorId: null,
      payload: { registryId: REG_ID },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    expect(formulas.recalcCells).toHaveBeenCalledTimes(1);
  });

  it('пересчитывает зависимые задачи при смене taskVisibility типа задач', async () => {
    const { runner, formulas } = setup();
    const handler = new TaskFormulaTypeVisibilityHandler(runner);

    await handler.handle({
      id: 'e3',
      type: WORKFLOW_EVENTS.TYPE_UPDATED,
      actorId: 'u1',
      payload: { fields: ['name'] },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    expect(formulas.recalcCells).not.toHaveBeenCalled();

    await handler.handle({
      id: 'e4',
      type: WORKFLOW_EVENTS.TYPE_UPDATED,
      actorId: 'u1',
      payload: { fields: ['config.taskVisibility'] },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    expect(formulas.recalcCells).toHaveBeenCalledTimes(1);
    expect(formulas.materializeBindings).toHaveBeenCalledWith(expect.anything(), 'u1', TASK_ID, {
      placeId: TYPE_ID,
    });
  });

  it('enqueueOrRun поддерживает TYPE_CHANGED и PROJECT_EVENTS.UPDATED (visibility) и ставит в BullMQ', async () => {
    const { runner, formulas } = setup();
    await runner.processQueuedEvent({
      id: 'e-vis',
      type: TASK_EVENTS.UPDATED,
      actorId: 'u1',
      payload: { taskId: TASK_ID, fields: ['confidential'] },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    await runner.processQueuedEvent({
      id: 'e-type',
      type: TASK_EVENTS.TYPE_CHANGED,
      actorId: 'u1',
      payload: { taskId: TASK_ID },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    await runner.processQueuedEvent({
      id: 'e-proj',
      type: PROJECT_EVENTS.UPDATED,
      actorId: 'u1',
      payload: { projectId: REG_ID, fields: ['visibility'] },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    expect(formulas.materializeBindings).toHaveBeenCalledTimes(3);

    const queue = { isReady: vi.fn(() => true), enqueue: vi.fn(async () => undefined) };
    const queuedRunner = new TaskFormulaRegistryRunner(
      {} as never,
      formulas as never,
      {} as never,
      { setContext: vi.fn(), debug: vi.fn(), warn: vi.fn() } as never,
      queue as never,
    );
    await queuedRunner.enqueueOrRun({
      id: 'e-q',
      type: WORKFLOW_EVENTS.TYPE_UPDATED,
      actorId: null,
      payload: { fields: ['config.taskVisibility'] },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    expect(queue.enqueue).toHaveBeenCalledTimes(1);
  });

  it('TaskTypeFormulaHandler и TaskFormulaProjectSourceHandler (visibility) пересчитывают и делегируют в runner', async () => {
    const T2 = '00000000-0000-4000-8000-000000000998';
    const PARENT = '00000000-0000-4000-8000-000000000997';
    const NODE = '00000000-0000-4000-8000-000000000996';
    const txRunner = { run: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn({})) };
    const formulas = { recalcCells: vi.fn(async () => undefined) };
    const cells = {
      dependentCellsByDepPrefix: vi.fn(async () => [
        { cellId: 'c1', hostKind: 'task', hostId: T2, fieldId: 'f1' },
      ]),
      dependentCellsByDepKey: vi.fn(async (key: string) =>
        key === `subtasks:task:${PARENT}`
          ? [{ cellId: 'c2', hostKind: 'task', hostId: PARENT, fieldId: 'f2' }]
          : [],
      ),
      dependentCellsByValues: vi.fn(async () => []),
    };
    const runner = { enqueueOrRun: vi.fn(async () => undefined) };
    const typeHandler = new TaskTypeFormulaHandler(
      txRunner as never,
      formulas as never,
      cells as never,
      runner as never,
    );
    await typeHandler.handle({
      id: 'e-ttc',
      type: TASK_EVENTS.TYPE_CHANGED,
      actorId: 'u1',
      payload: { taskId: TASK_ID, number: 1, audience: [], parentId: PARENT, nodeId: NODE },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    expect(formulas.recalcCells).toHaveBeenCalledWith(expect.anything(), 'u1', TASK_ID, [], 1);
    expect(formulas.recalcCells).toHaveBeenCalledWith(expect.anything(), 'u1', T2, [], 1);
    expect(formulas.recalcCells).toHaveBeenCalledWith(expect.anything(), 'u1', PARENT, [], 1);
    expect(runner.enqueueOrRun).toHaveBeenCalledTimes(1);

    cells.dependentCellsByDepKey.mockClear();
    runner.enqueueOrRun.mockClear();
    const projHandler = new TaskFormulaProjectSourceHandler(
      txRunner as never,
      formulas as never,
      cells as never,
      { setContext: vi.fn(), debug: vi.fn(), warn: vi.fn() } as never,
      runner as never,
    );
    await projHandler.handle({
      id: 'e-pv',
      type: PROJECT_EVENTS.UPDATED,
      actorId: 'u1',
      payload: { projectId: REG_ID, fields: ['visibility'] },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    expect(runner.enqueueOrRun).toHaveBeenCalledTimes(1);
    expect(cells.dependentCellsByDepKey).not.toHaveBeenCalled();
  });
});
