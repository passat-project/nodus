import { describe, expect, it, vi } from 'vitest';
import type { FormulaNode } from '@nodus/contracts';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import type { ConditionHost } from '../../../custom-fields/ports/condition-records.port.js';
import { ConditionEvaluator } from './evaluator.service.js';

const REG_ID = '00000000-0000-4000-8000-000000000010';
const ROW_ID = '00000000-0000-4000-8000-000000000020';
const PROJ_ID = '00000000-0000-4000-8000-000000000030';
const ACTOR = { id: '00000000-0000-4000-8000-000000000001', permissions: [] };
const FORMULA: FormulaNode = { kind: 'literal', value: true };

/** Собирает ConditionEvaluator с минимальными моками для проверки формульных условий (#636). */
function makeEvaluator() {
  const cells = {
    evaluate: vi.fn(async () => ({ value: true, error: null })),
  };
  const evaluator = new ConditionEvaluator(
    { selection: vi.fn(), visibleOf: vi.fn() } as never,
    cells as never,
    { definitions: vi.fn(async () => []) } as never,
    { workflowIdOf: vi.fn(async () => null) } as never,
    { findStages: vi.fn(async () => []) } as never,
  );
  return { evaluator, cells };
}

describe('ConditionEvaluator — формульные условия на registry_row (#636)', () => {
  it('пробрасывает hostData из snapshot при registry_row_deleted и не передаёт hostData для живой строки', async () => {
    const { evaluator, cells } = makeEvaluator();
    const tx = {} as TransactionClient;

    // Удалённая строка реестра: есть snapshot → передаём hostData, чтобы не упасть с 404.
    const deletedHost: ConditionHost = {
      kind: 'registry_row',
      id: ROW_ID,
      snapshot: {
        typeId: REG_ID,
        projectId: PROJ_ID,
        nodeId: null,
        taskId: null,
        letterId: null,
        values: {},
      },
    };
    const deletedRt = await evaluator.runtime(tx, deletedHost, ACTOR);
    expect(await deletedRt.conditionPasses({ kind: 'formula', formula: FORMULA })).toBe(true);
    expect(cells.evaluate).toHaveBeenLastCalledWith('registry_row', ROW_ID, FORMULA, {
      actor: ACTOR,
      tx,
      hostData: {
        kind: 'registry_row',
        id: ROW_ID,
        projectId: PROJ_ID,
        nodeId: null,
        parentId: null,
        letterId: null,
        placeId: REG_ID,
        confidential: false,
        values: {},
        system: {},
      },
    });

    // Живая строка реестра без snapshot: hostData не подставляется, читается актуальная строка из БД.
    const liveRt = await evaluator.runtime(tx, { kind: 'registry_row', id: ROW_ID }, ACTOR);
    expect(await liveRt.conditionPasses({ kind: 'formula', formula: FORMULA })).toBe(true);
    expect(cells.evaluate).toHaveBeenLastCalledWith('registry_row', ROW_ID, FORMULA, {
      actor: ACTOR,
      tx,
    });
  });
});
