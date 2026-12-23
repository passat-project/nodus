import { describe, expect, it, vi } from 'vitest';
import {
  CORRESPONDENCE_EVENTS,
  CUSTOM_FIELD_EVENTS,
  PROJECT_EVENTS,
  REGISTRY_EVENTS,
  TASK_EVENTS,
} from '@nodus/contracts';

import {
  materializeRegistryRowBindings,
  RegistryFormulaRecalcHandler,
} from './registry-formula-recalc.handler.js';

/**
 * Юнит-тесты фоновой материализации формул строк реестра (BIZ-08)
 * и синхронизации контекста при переносе задачи/письма (BIZ-09).
 */

const REG_ID = '11111111-1111-4111-8111-111111111111';
const ROW_ID = '22222222-2222-4222-8222-222222222222';
const DEF_ID = '33333333-3333-4333-8333-333333333333';
const PROJ_ID = '44444444-4444-4444-8444-444444444444';
const NODE_ID = '55555555-5555-4555-8555-555555555555';
const TASK_ID = '66666666-6666-4666-8666-666666666666';
const LETTER_ID = '77777777-7777-4777-8777-777777777777';

/** Создаёт доменное событие для обработчика реестра. */
function makeEvent(type: string, payload: Record<string, unknown>) {
  return {
    id: 'evt-1',
    type,
    actorId: 'user-1',
    payload,
    createdAt: '2026-12-04T00:00:00.000Z',
  };
}

/** Создаёт мок транзакции с поддержкой SAVEPOINT. */
function makeTx() {
  return { $executeRawUnsafe: vi.fn(async () => 0) };
}

describe('materializeRegistryRowBindings (BIZ-08)', () => {
  it('обновляет и очищает поля в SAVEPOINT только при фактических изменениях', async () => {
    const tx = makeTx();
    const rows = { updateCustomFields: vi.fn(async () => undefined) };
    const formulaCells = {
      computeBindingValues: vi.fn(async () => ({
        changedFields: ['f1', 'f2'],
        values: { f1: 'новое', f2: null },
      })),
    };

    const res = await materializeRegistryRowBindings(
      tx as never,
      rows as never,
      formulaCells as never,
      REG_ID,
      ROW_ID,
      { f2: 'старое', keep: 1 },
    );

    expect(res.changedFields).toEqual(['f1', 'f2']);
    expect(res.customFields).toEqual({ keep: 1, f1: 'новое' });
    expect(rows.updateCustomFields).toHaveBeenCalledWith(ROW_ID, { keep: 1, f1: 'новое' }, tx);
  });

  it('без вычисленных изменений или без порта formulaCells ничего не пишет', async () => {
    const tx = makeTx();
    const rows = { updateCustomFields: vi.fn(async () => undefined) };
    const empty = await materializeRegistryRowBindings(
      tx as never,
      rows as never,
      undefined,
      REG_ID,
      ROW_ID,
      { a: 1 },
    );
    expect(empty.changedFields).toEqual([]);
    expect(rows.updateCustomFields).not.toHaveBeenCalled();
  });
});

describe('RegistryFormulaRecalcHandler (BIZ-08, BIZ-09, PERF-03)', () => {
  function setup() {
    const tx = makeTx();
    const txRunner = { run: vi.fn(async (fn: (c: unknown) => unknown) => fn(tx)) };
    const rows = {
      syncContextByHost: vi.fn(async () => 1),
      findActiveInScope: vi.fn(async () => [
        { id: ROW_ID, createdAt: new Date('2026-12-01T00:00:00Z') },
      ]),
      lockForUpdate: vi.fn(async () => true),
      findById: vi.fn(async () => ({ id: ROW_ID, customFields: { old: 1 } })),
      updateCustomFields: vi.fn(async () => undefined),
    };
    const formulaCells = {
      numberByDefinitionId: vi.fn(async () => 11),
      bindingTargetsForChange: vi.fn(async () => [
        { targetKind: 'registry_kind', targetId: REG_ID },
      ]),
      computeBindingValues: vi.fn(async () => ({
        changedFields: ['f1'],
        values: { f1: 42 },
      })),
    };
    const access = { invalidateCache: vi.fn() };
    const handler = new RegistryFormulaRecalcHandler(
      txRunner as never,
      rows as never,
      formulaCells as never,
      access as never,
    );
    return { handler, rows, formulaCells, access, tx };
  }

  it('событие строки реестра сбрасывает кэш доступа и пересчитывает зависимые ВПР-реестры', async () => {
    const { handler, access, rows, formulaCells } = setup();
    await handler.handle(makeEvent(REGISTRY_EVENTS.ROW_UPDATED, { registryId: REG_ID }));

    expect(access.invalidateCache).toHaveBeenCalledWith(REG_ID);
    expect(formulaCells.bindingTargetsForChange).toHaveBeenCalledWith({
      targetKind: 'registry_kind',
      registryId: REG_ID,
    });
    expect(rows.updateCustomFields).toHaveBeenCalledTimes(1);
  });

  it('смена defaultFormula/companyValue/удаление атрибута пересчитывает затронутые реестры', async () => {
    const { handler, formulaCells, rows } = setup();
    await handler.handle(
      makeEvent(CUSTOM_FIELD_EVENTS.DEFINITION_CHANGED, {
        definitionId: DEF_ID,
        change: 'updated',
        fields: ['companyValue'],
      }),
    );
    expect(formulaCells.numberByDefinitionId).toHaveBeenCalledWith(DEF_ID);
    expect(rows.updateCustomFields).toHaveBeenCalledTimes(1);

    // Игнорирует посторонние поля (например, name) без пересчёта.
    rows.updateCustomFields.mockClear();
    await handler.handle(
      makeEvent(CUSTOM_FIELD_EVENTS.DEFINITION_CHANGED, {
        definitionId: DEF_ID,
        change: 'updated',
        fields: ['name'],
      }),
    );
    expect(rows.updateCustomFields).not.toHaveBeenCalled();
  });

  it('BIZ-09: перенос задачи и письма синхронизирует project_id/node_id строк и пересчитывает формулы', async () => {
    const { handler, rows, tx } = setup();
    await handler.handle(
      makeEvent(TASK_EVENTS.UPDATED, {
        taskId: TASK_ID,
        projectId: PROJ_ID,
        previousProjectId: null,
        nodeId: NODE_ID,
        previousNodeId: null,
      }),
    );
    expect(rows.syncContextByHost).toHaveBeenCalledWith(
      { taskId: TASK_ID },
      { projectId: PROJ_ID, nodeId: NODE_ID },
      tx,
    );

    rows.syncContextByHost.mockClear();
    await handler.handle(
      makeEvent(CORRESPONDENCE_EVENTS.LETTER_UPDATED, {
        letterId: LETTER_ID,
        changes: [{ field: 'projectId', from: null, to: PROJ_ID }],
      }),
    );
    expect(rows.syncContextByHost).toHaveBeenCalledWith(
      { letterId: LETTER_ID },
      { projectId: PROJ_ID, nodeId: null },
      tx,
    );
  });

  it('обновление проекта и папки сбрасывает кэш и пересчитывает строки в рамках контекста; ошибка строки изолирована', async () => {
    const { handler, access, rows } = setup();
    await handler.handle(makeEvent(PROJECT_EVENTS.UPDATED, { projectId: PROJ_ID }));
    expect(access.invalidateCache).toHaveBeenCalledWith();
    expect(rows.findActiveInScope).toHaveBeenCalledWith(
      expect.objectContaining({ registryId: REG_ID, projectId: PROJ_ID }),
    );

    rows.findById.mockRejectedValueOnce(new Error('сбой чтения строки'));
    await expect(
      handler.handle(makeEvent(PROJECT_EVENTS.NODE_UPDATED, { nodeId: NODE_ID })),
    ).resolves.toBeUndefined();
  });

  it('TASK_EVENTS.STAGE_CHANGED и REGISTRY_EVENTS.ROW_DELETED пересчитывают зависимые ref-формулы (#557)', async () => {
    const { handler, rows, formulaCells } = setup();
    (rows as Record<string, unknown>).findIdsReferencingValue = vi.fn(async () => [ROW_ID]);
    await handler.handle(makeEvent(TASK_EVENTS.STAGE_CHANGED, { taskId: TASK_ID }));
    expect(formulaCells.bindingTargetsForChange).toHaveBeenCalledWith({
      targetKind: 'registry_kind',
      sourceKind: 'ref',
    });
    expect(rows.updateCustomFields).toHaveBeenCalled();

    rows.updateCustomFields.mockClear();
    await handler.handle(makeEvent(REGISTRY_EVENTS.ROW_DELETED, { registryId: REG_ID }));
    expect(formulaCells.bindingTargetsForChange).toHaveBeenCalledWith({
      targetKind: 'registry_kind',
      registryId: REG_ID,
    });
  });
});
