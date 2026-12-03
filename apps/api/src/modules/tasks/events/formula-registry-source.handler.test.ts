import { describe, expect, it, vi } from 'vitest';
import { REGISTRY_EVENTS, type DomainEvent } from '@nodus/contracts';

import type { TransactionRunner } from '../../../core/database/transaction-runner.js';
import type { FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import type { TaskFormulaService } from '../tasks/task-formula.service.js';
import {
  TaskFormulaRegistryCreatedHandler,
  TaskFormulaRegistryDeletedHandler,
  TaskFormulaRegistryRunner,
  TaskFormulaRegistryUpdatedHandler,
} from './formula-registry-source.handler.js';

const REG_ID = '00000000-0000-4000-8000-000000000010';
const ROW_ID = '00000000-0000-4000-8000-000000000020';
const TASK_A = '00000000-0000-4000-8000-000000000031';
const TASK_B = '00000000-0000-4000-8000-000000000032';

function makeEvent(type: string): DomainEvent<Record<string, unknown>> {
  return {
    id: 'evt-1',
    type,
    createdAt: new Date().toISOString(),
    actorId: 'u-1',
    aggregateType: 'registry_row',
    aggregateId: ROW_ID,
    payload: {
      registryId: REG_ID,
      rowId: ROW_ID,
      projectId: null,
      nodeId: null,
      taskId: null,
      letterId: null,
      ...(type === REGISTRY_EVENTS.ROW_UPDATED ? { fields: ['cf.f1'] } : {}),
    },
  };
}

describe('TaskFormulaRegistry*Handler (#636)', () => {
  it('пересчитывает зависимые задачи при ROW_CREATED (ВПР) и ROW_UPDATED/DELETED (ВПР + ссылки)', async () => {
    const tx = {} as never;
    const txRunner = { run: vi.fn(async (fn: (t: unknown) => Promise<void>) => fn(tx)) };
    const formulas = { recalcCells: vi.fn(async () => undefined) };
    const cells = {
      dependentCellsByDepKey: vi.fn(async (key: string) =>
        key === `registry:${REG_ID}` ? [{ hostKind: 'task', hostId: TASK_A, fieldId: 'f1' }] : [],
      ),
      dependentCellsByDepPrefix: vi.fn(async () => [
        { hostKind: 'task', hostId: TASK_B, fieldId: 'f2' },
        { hostKind: 'letter', hostId: 'letter-1', fieldId: 'f3' },
      ]),
    };
    const logger = { setContext: vi.fn(), debug: vi.fn() };
    const runner = new TaskFormulaRegistryRunner(
      txRunner as unknown as TransactionRunner,
      formulas as unknown as TaskFormulaService,
      cells as unknown as FormulaCells,
      logger as never,
    );

    const onCreated = new TaskFormulaRegistryCreatedHandler(runner);
    await onCreated.handle(makeEvent(REGISTRY_EVENTS.ROW_CREATED));
    expect(cells.dependentCellsByDepPrefix).not.toHaveBeenCalled();
    expect(formulas.recalcCells).toHaveBeenCalledWith(tx, 'u-1', TASK_A, [], 1);

    formulas.recalcCells.mockClear();
    const onUpdated = new TaskFormulaRegistryUpdatedHandler(runner);
    await onUpdated.handle(makeEvent(REGISTRY_EVENTS.ROW_UPDATED));
    expect(cells.dependentCellsByDepPrefix).toHaveBeenCalledWith(`v:registry_row:${ROW_ID}:`);
    expect(formulas.recalcCells).toHaveBeenCalledWith(tx, 'u-1', TASK_A, [], 1);
    expect(formulas.recalcCells).toHaveBeenCalledWith(tx, 'u-1', TASK_B, [], 1);
    expect(formulas.recalcCells).toHaveBeenCalledTimes(2);

    formulas.recalcCells.mockClear();
    const onDeleted = new TaskFormulaRegistryDeletedHandler(runner);
    await onDeleted.handle(makeEvent(REGISTRY_EVENTS.ROW_DELETED));
    expect(formulas.recalcCells).toHaveBeenCalledTimes(2);
  });
});
