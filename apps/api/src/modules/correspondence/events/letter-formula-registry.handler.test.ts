import { describe, expect, it, vi } from 'vitest';
import { REGISTRY_EVENTS, type DomainEvent } from '@nodus/contracts';

import {
  LetterFormulaRegistryCreatedHandler,
  LetterFormulaRegistryDeletedHandler,
  LetterFormulaRegistryRunner,
  LetterFormulaRegistryUpdatedHandler,
} from './letter-formula-registry.handler.js';

const REG_ID = '00000000-0000-4000-8000-000000000010';
const ROW_ID = '00000000-0000-4000-8000-000000000020';
const LETTER_1 = '00000000-0000-4000-8000-000000000051';
const LETTER_2 = '00000000-0000-4000-8000-000000000052';
const ACTOR_ID = '00000000-0000-4000-8000-000000000001';

/** Создаёт раннер и хендлеры пересчёта формул писем по событиям реестров (#636). */
function makeSuite() {
  const tx = { kind: 'tx' };
  const txRunner = { run: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)) };
  const formulas = { recalcCells: vi.fn(async () => undefined) };
  const cells = {
    dependentCellsByDepKey: vi.fn(async (key: string) => {
      if (key === `registry:${REG_ID}`) {
        return [
          { hostKind: 'letter', hostId: LETTER_1 },
          { hostKind: 'project', hostId: 'ignored-project' },
        ];
      }
      if (key === `system:registry_row:${ROW_ID}`) {
        return [{ hostKind: 'letter', hostId: LETTER_2 }];
      }
      return [];
    }),
    dependentCellsByDepPrefix: vi.fn(async () => [{ hostKind: 'letter', hostId: LETTER_1 }]),
  };
  const logger = { setContext: vi.fn(), debug: vi.fn() };
  const runner = new LetterFormulaRegistryRunner(
    txRunner as never,
    formulas as never,
    cells as never,
    logger as never,
  );
  return {
    runner,
    created: new LetterFormulaRegistryCreatedHandler(runner),
    updated: new LetterFormulaRegistryUpdatedHandler(runner),
    deleted: new LetterFormulaRegistryDeletedHandler(runner),
    tx,
    txRunner,
    formulas,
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

describe('LetterFormulaRegistryRunner & Handlers (#636)', () => {
  it('row_created: пересчитывает только письма с ВПР по реестру', async () => {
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
    expect(formulas.recalcCells).toHaveBeenCalledTimes(1);
    expect(formulas.recalcCells).toHaveBeenCalledWith(tx, ACTOR_ID, LETTER_1, [], 1);
  });

  it('row_updated и row_deleted: дедуплицируют хосты по ВПР и ссылкам на строку', async () => {
    const { updated, deleted, formulas, tx } = makeSuite();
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
    expect(formulas.recalcCells).toHaveBeenCalledWith(tx, ACTOR_ID, LETTER_1, [], 1);
    expect(formulas.recalcCells).toHaveBeenCalledWith(tx, ACTOR_ID, LETTER_2, [], 1);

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
    expect(formulas.recalcCells).toHaveBeenCalledTimes(4);
  });

  it('невалидный payload и отсутствие зависимых писем пропускаются без транзакции', async () => {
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
