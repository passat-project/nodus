import { describe, expect, it, vi } from 'vitest';
import { PROJECT_EVENTS, REGISTRY_EVENTS, TASK_EVENTS, type DomainEvent } from '@nodus/contracts';

import type {
  TransactionClient,
  TransactionRunner,
} from '../../../core/database/transaction-runner.js';
import type { FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import type { ProjectFormulaRecalcService } from '../project-formula-recalc.service.js';
import {
  FolderIndicatorsEventRunner,
  RegistryRowDeletedFolderIndicatorsHandler,
  RegistryRowUpdatedFolderIndicatorsHandler,
  TaskTimeLoggedFolderIndicatorsHandler,
} from './folder-indicators.handler.js';
import { ProjectStageChangedFormulaHandler } from './formula-recalc.handler.js';

const P_ID = '11111111-1111-4111-8111-111111111111';
const N_ID = '22222222-2222-4222-8222-222222222222';
const T_ID = '33333333-3333-4333-8333-333333333333';
const R_ID = '44444444-4444-4444-8444-444444444444';
const ROW_ID = '55555555-5555-4555-8555-555555555555';
const U_ID = '66666666-6666-4666-8666-666666666666';

function mkEvent(
  type: string,
  payload: Record<string, unknown>,
): DomainEvent<Record<string, unknown>> {
  return {
    id: 'e1',
    type,
    actorId: U_ID,
    aggregateType: 'project',
    aggregateId: P_ID,
    payload,
    createdAt: '2026-12-07T00:00:00.000Z',
  };
}

describe('Событийные обработчики проектов Б9/Б10 (#856, #557)', () => {
  it('ProjectStageChangedFormulaHandler пересчитывает формулы проекта и зависимых папок', async () => {
    const tx = {} as TransactionClient;
    const txRunner = { run: vi.fn(async <T>(fn: (t: TransactionClient) => Promise<T>) => fn(tx)) };
    const formulas = {
      recalcProjectCells: vi.fn(async () => undefined),
      recalcNodes: vi.fn(async () => undefined),
    };
    const cells = {
      dependentCellsByDepKey: vi.fn(async () => [
        { hostKind: 'node', hostId: N_ID, fieldId: 'f1' },
      ]),
    };
    const logger = { setContext: vi.fn(), debug: vi.fn() };

    const handler = new ProjectStageChangedFormulaHandler(
      txRunner as unknown as TransactionRunner,
      formulas as unknown as ProjectFormulaRecalcService,
      cells as unknown as FormulaCells,
      logger as never,
    );

    await handler.handle(
      mkEvent(PROJECT_EVENTS.STAGE_CHANGED, {
        projectId: P_ID,
        fromStageId: N_ID,
        toStageId: T_ID,
        fromStageName: 'А',
        toStageName: 'Б',
        fromSystemState: 'backlog',
        toSystemState: 'active',
        transitionId: null,
        transitionName: 'Старт',
        audience: [U_ID],
      }),
    );

    expect(formulas.recalcProjectCells).toHaveBeenCalledWith(tx, U_ID, P_ID, [], 1);
    expect(formulas.recalcNodes).toHaveBeenCalledWith(tx, U_ID, P_ID, [N_ID], 1);
  });

  it('TaskTimeLogged и RegistryRow(Updated/Deleted) запускают пересчёт показателей папки', async () => {
    const runner = {
      recalcForTask: vi.fn(async () => undefined),
      recalcForRegistryRow: vi.fn(async () => undefined),
    } as unknown as FolderIndicatorsEventRunner & {
      recalcForTask: ReturnType<typeof vi.fn>;
      recalcForRegistryRow: ReturnType<typeof vi.fn>;
    };

    expect(TaskTimeLoggedFolderIndicatorsHandler.eventTypes).toEqual([
      TASK_EVENTS.TIME_LOGGED,
      TASK_EVENTS.TIME_UPDATED,
    ]);
    await new TaskTimeLoggedFolderIndicatorsHandler(runner).handle(
      mkEvent(TASK_EVENTS.TIME_LOGGED, { taskId: T_ID, number: 1, audience: [U_ID] }),
    );
    await new TaskTimeLoggedFolderIndicatorsHandler(runner).handle(
      mkEvent(TASK_EVENTS.TIME_UPDATED, { taskId: T_ID, number: 1, audience: [U_ID] }),
    );
    expect(runner.recalcForTask).toHaveBeenCalledTimes(2);
    expect(runner.recalcForTask).toHaveBeenCalledWith(T_ID, [], U_ID);

    const rowPayload = {
      registryId: R_ID,
      rowId: ROW_ID,
      projectId: P_ID,
      nodeId: N_ID,
      taskId: null,
      letterId: null,
    };
    await new RegistryRowUpdatedFolderIndicatorsHandler(runner).handle(
      mkEvent(REGISTRY_EVENTS.ROW_UPDATED, { ...rowPayload, fields: ['cf.1'] }),
    );
    await new RegistryRowDeletedFolderIndicatorsHandler(runner).handle(
      mkEvent(REGISTRY_EVENTS.ROW_DELETED, rowPayload),
    );

    expect(runner.recalcForRegistryRow).toHaveBeenCalledTimes(2);
  });
});
