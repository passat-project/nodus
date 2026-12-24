import { describe, expect, it, vi } from 'vitest';
import { PROJECT_EVENTS, REGISTRY_EVENTS, TASK_EVENTS, WORKFLOW_EVENTS } from '@nodus/contracts';

import {
  LetterFormulaRegistryMetaHandler,
  LetterFormulaRegistryRunner,
  LetterFormulaTypeVisibilityHandler,
} from './letter-formula-registry.handler.js';
import {
  LetterFormulaProjectSourceHandler,
  LetterFormulaTaskSourceHandler,
  LetterFormulaTaskTypeChangedHandler,
} from './letter-formula-source.handler.js';

const REG_ID = '00000000-0000-4000-8000-000000000901';
const LETTER_ID = '00000000-0000-4000-8000-000000000902';
const TYPE_ID = '00000000-0000-4000-8000-000000000903';

function setup() {
  const tx = {
    letter: {
      findMany: vi.fn(async () => [{ id: LETTER_ID, typeId: TYPE_ID }]),
    },
    $queryRaw: vi.fn(async () => [{ id: LETTER_ID, typeId: TYPE_ID }]),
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
      { cellId: 'c1', hostKind: 'letter', hostId: LETTER_ID, fieldId: 'f1' },
    ]),
    dependentCellsByDepPrefix: vi.fn(async () => [
      { cellId: 'c2', hostKind: 'letter', hostId: LETTER_ID, fieldId: 'f2' },
    ]),
    bindingTargetsForChange: vi.fn(async () => [{ targetKind: 'process_type', targetId: TYPE_ID }]),
  };
  const logger = { setContext: vi.fn(), debug: vi.fn(), warn: vi.fn() };
  const customFields = {
    definitions: vi.fn(async () => [
      { id: 'cf-task', type: 'task' },
      { id: 'cf-proj', type: 'project' },
      { id: 'cf-row', type: 'registry_row' },
    ]),
  };
  const runner = new LetterFormulaRegistryRunner(
    txRunner as never,
    formulas as never,
    cells as never,
    logger as never,
    undefined,
    customFields as never,
  );
  return { runner, formulas, cells, tx };
}

/** Unit-тесты пересчёта формул писем при смене доступа реестра и типа задач. */
describe('LetterFormulaRegistryMetaHandler & LetterFormulaTypeVisibilityHandler', () => {
  it('пересчитывает письма и материализует привязки при смене accessJson / архивации реестра', async () => {
    const { runner, formulas } = setup();
    const handler = new LetterFormulaRegistryMetaHandler(runner);

    // Постороннее поле (name) не вызывает пересчёт.
    await handler.handle({
      id: 'e0',
      type: REGISTRY_EVENTS.UPDATED,
      actorId: 'u1',
      payload: { registryId: REG_ID, fields: ['name'] },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    expect(formulas.recalcCells).not.toHaveBeenCalled();

    // Смена accessJson и архивация запускают пересчёт и материализацию привязок.
    await handler.handle({
      id: 'e1',
      type: REGISTRY_EVENTS.UPDATED,
      actorId: 'u1',
      payload: { registryId: REG_ID, fields: ['accessJson'] },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    expect(formulas.recalcCells).toHaveBeenCalledWith(expect.anything(), 'u1', LETTER_ID, [], 1);
    expect(formulas.materializeBindings).toHaveBeenCalledWith(
      expect.anything(),
      'u1',
      LETTER_ID,
      TYPE_ID,
    );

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

  it('пересчитывает зависимые письма при смене taskVisibility типа задач', async () => {
    const { runner, formulas } = setup();
    const handler = new LetterFormulaTypeVisibilityHandler(runner);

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
    expect(formulas.recalcCells).toHaveBeenCalledWith(expect.anything(), 'u1', LETTER_ID, [], 1);
    expect(formulas.materializeBindings).toHaveBeenCalledWith(
      expect.anything(),
      'u1',
      LETTER_ID,
      TYPE_ID,
    );
  });

  it('enqueueOrRun ставит в BullMQ, пересчитывает письма проекта и поддерживает TYPE_CHANGED', async () => {
    const { runner, formulas, cells } = setup();
    await runner.processQueuedEvent({
      id: 'e-proj',
      type: PROJECT_EVENTS.UPDATED,
      actorId: 'u1',
      payload: { projectId: REG_ID, fields: ['visibility'] },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    // При смене видимости проекта пересчитываются и `registry_lookup` в `default_formula`,
    // и собственные `formula_cells` писем проекта.
    expect(cells.bindingTargetsForChange).toHaveBeenCalledWith({
      targetKind: 'process_type',
      sourceKind: 'registry_lookup',
    });
    expect(formulas.recalcCells).toHaveBeenCalledWith(expect.anything(), 'u1', LETTER_ID, [], 1);

    await runner.processQueuedEvent({
      id: 'e-task',
      type: TASK_EVENTS.UPDATED,
      actorId: 'u1',
      payload: { taskId: REG_ID, fields: ['confidential'] },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    await runner.processQueuedEvent({
      id: 'e-type',
      type: TASK_EVENTS.TYPE_CHANGED,
      actorId: 'u1',
      payload: { taskId: REG_ID },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    expect(formulas.materializeBindings).toHaveBeenCalledTimes(3);

    const queue = { isReady: vi.fn(() => true), enqueue: vi.fn(async () => undefined) };
    const queuedRunner = new LetterFormulaRegistryRunner(
      {} as never,
      formulas as never,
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

  it('runForRegistryAccess использует адресный registryRowAttrNumbers вместо скана всех реестров', async () => {
    const { runner, cells } = setup();
    (cells as Record<string, unknown>).registryRowAttrNumbers = vi.fn(async () => [7]);
    (cells as Record<string, unknown>).dependentCellsByAttrNumber = vi.fn(async () => [
      { cellId: 'c7', hostKind: 'letter', hostId: LETTER_ID, fieldId: 'f7' },
    ]);
    await runner.runForRegistryAccess(REG_ID, 'u1');
    expect(cells.dependentCellsByDepPrefix).not.toHaveBeenCalled();
    expect(
      (cells as unknown as { dependentCellsByAttrNumber: ReturnType<typeof vi.fn> })
        .dependentCellsByAttrNumber,
    ).toHaveBeenCalledWith(7);
  });

  it('LetterFormulaTaskTypeChangedHandler делегирует TASK_EVENTS.TYPE_CHANGED в runner', async () => {
    const { runner, formulas } = setup();
    const handler = new LetterFormulaTaskTypeChangedHandler(runner);
    await handler.handle({
      id: 'e-ttc',
      type: TASK_EVENTS.TYPE_CHANGED,
      actorId: 'u1',
      payload: { taskId: REG_ID },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    expect(formulas.recalcCells).toHaveBeenCalledWith(expect.anything(), 'u1', LETTER_ID, [], 1);
    expect(formulas.materializeBindings).toHaveBeenCalledTimes(1);
  });

  it('LetterFormulaProjectSourceHandler и LetterFormulaTaskSourceHandler делегируют visibility/confidential в runner без дубля', async () => {
    const txRunner = { run: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn({})) };
    const runner = { enqueueOrRun: vi.fn(async () => undefined) };
    const cells = {
      dependentCellsByDepKey: vi.fn(async () => []),
      dependentCellsByDepPrefix: vi.fn(async () => []),
    };
    const logger = { setContext: vi.fn(), debug: vi.fn(), warn: vi.fn() };
    const projHandler = new LetterFormulaProjectSourceHandler(
      txRunner as never,
      { recalcCells: vi.fn() } as never,
      cells as never,
      logger as never,
      runner as never,
    );
    await projHandler.handle({
      id: 'e-lpv',
      type: PROJECT_EVENTS.UPDATED,
      actorId: 'u1',
      payload: { projectId: REG_ID, fields: ['visibility'] },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    expect(runner.enqueueOrRun).toHaveBeenCalledTimes(1);
    expect(cells.dependentCellsByDepKey).not.toHaveBeenCalled();

    runner.enqueueOrRun.mockClear();
    const taskHandler = new LetterFormulaTaskSourceHandler(
      txRunner as never,
      { recalcCells: vi.fn() } as never,
      cells as never,
      logger as never,
      runner as never,
    );
    await taskHandler.handle({
      id: 'e-ltc',
      type: TASK_EVENTS.UPDATED,
      actorId: 'u1',
      payload: { taskId: REG_ID, number: 1, audience: [], fields: ['confidential'] },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    expect(runner.enqueueOrRun).toHaveBeenCalledTimes(1);
    expect(cells.dependentCellsByDepPrefix).not.toHaveBeenCalled();
  });
});
