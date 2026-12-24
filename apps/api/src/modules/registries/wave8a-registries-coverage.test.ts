import { describe, expect, it, vi } from 'vitest';
import {
  CORRESPONDENCE_EVENTS,
  ErrorCode,
  PROJECT_EVENTS,
  REGISTRY_EVENTS,
  TASK_EVENTS,
  WORKFLOW_EVENTS,
} from '@nodus/contracts';

import { RegistryFormulaRecalcHandler } from './events/registry-formula-recalc.handler.js';
import { resolveRowCreateContext } from './registry-row.helpers.js';

const USER = {
  id: '00000000-0000-4000-8000-000000000941',
  email: 'u@nodus.local',
  displayName: 'Иван',
  permissions: [],
};
const PROJ = '00000000-0000-4000-8000-000000000942';
const NODE = '00000000-0000-4000-8000-000000000943';
const TASK = '00000000-0000-4000-8000-000000000944';
const LETTER = '00000000-0000-4000-8000-000000000945';
const REG = '00000000-0000-4000-8000-000000000946';
const ROW = '00000000-0000-4000-8000-000000000947';

/** Покрытие всех веток `resolveRowCreateContext` и событий `RegistryFormulaRecalcHandler`. */
describe('Wave 8A: resolveRowCreateContext и RegistryFormulaRecalcHandler', () => {
  it('resolveRowCreateContext: согласует nodeId, taskId и letterId, отклоняет конфликты единым 404', async () => {
    const ports = {
      projects: {
        refsFor: vi.fn(async (_u: unknown, ids: string[]) =>
          ids.includes(PROJ) ? [{ id: PROJ, name: 'П' }] : [],
        ),
        assertNodeAllowed: vi.fn(async () => undefined),
      },
      nodes: {
        visibleFor: vi.fn(async () => true),
        refs: vi.fn(async () => [{ id: NODE, projectId: PROJ }]),
      },
      tasks: {
        visibleFor: vi.fn(async () => true),
        refs: vi.fn(async () => [{ id: TASK, projectId: PROJ, nodeId: NODE, deleted: false }]),
      },
      letters: {
        visibleFor: vi.fn(async () => true),
        refs: vi.fn(async () => [{ id: LETTER, projectId: PROJ, deleted: false }]),
      },
    };

    // Вывод projectId из nodeId и согласование taskId/letterId.
    expect(await resolveRowCreateContext(USER as never, { nodeId: NODE }, ports as never)).toEqual({
      projectId: PROJ,
      nodeId: NODE,
      taskId: null,
      letterId: null,
    });

    expect(await resolveRowCreateContext(USER as never, { taskId: TASK }, ports as never)).toEqual({
      projectId: PROJ,
      nodeId: NODE,
      taskId: TASK,
      letterId: null,
    });

    expect(
      await resolveRowCreateContext(USER as never, { letterId: LETTER }, ports as never),
    ).toEqual({ projectId: PROJ, nodeId: null, taskId: null, letterId: LETTER });

    // Конфликт nodeId с другим projectId → единый 404 Scope not accessible.
    ports.nodes.refs.mockResolvedValueOnce([{ id: NODE, projectId: 'other-proj' }]);
    await expect(
      resolveRowCreateContext(USER as never, { projectId: PROJ, nodeId: NODE }, ports as never),
    ).rejects.toMatchObject({
      code: ErrorCode.REGISTRY_SCOPE_FORBIDDEN,
      message: 'Scope not accessible',
      httpStatus: 404,
    });

    // Невидимая задача → единый 404.
    ports.tasks.visibleFor.mockResolvedValueOnce(false);
    await expect(
      resolveRowCreateContext(USER as never, { taskId: TASK }, ports as never),
    ).rejects.toMatchObject({ message: 'Scope not accessible', httpStatus: 404 });
  });

  it('RegistryFormulaRecalcHandler реагирует на accessJson, ARCHIVED, TYPE_UPDATED, LETTER_REGISTERED и пробрасывает 40P01', async () => {
    const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) };
    const rows = {
      syncContextByHost: vi.fn(async () => undefined),
      findActiveInScope: vi.fn(async () => [{ id: ROW, customFields: {}, createdAt: new Date() }]),
      lockForUpdate: vi.fn(async () => true),
      findById: vi.fn(async () => ({ id: ROW, customFields: {} })),
      updateCustomFields: vi.fn(async () => undefined),
    };
    const formulaCells = {
      bindingTargetsForChange: vi.fn(async () => [{ targetKind: 'registry_kind', targetId: REG }]),
      computeBindingValues: vi.fn(async () => ({ values: { f1: 7 }, changedFields: ['f1'] })),
    };
    const access = { invalidateCache: vi.fn() };
    const handler = new RegistryFormulaRecalcHandler(
      txRunner as never,
      rows as never,
      formulaCells as never,
      access as never,
    );

    await handler.handle({
      id: 'e1',
      type: REGISTRY_EVENTS.UPDATED,
      actorId: USER.id,
      payload: { registryId: REG, fields: ['accessJson'] },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    expect(access.invalidateCache).toHaveBeenCalledWith(REG);
    expect(rows.updateCustomFields).toHaveBeenCalledTimes(1);

    await handler.handle({
      id: 'e2',
      type: WORKFLOW_EVENTS.TYPE_UPDATED,
      actorId: USER.id,
      payload: { fields: ['config.taskVisibility'] },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    expect(access.invalidateCache).toHaveBeenCalledWith();

    await handler.handle({
      id: 'e3',
      type: CORRESPONDENCE_EVENTS.LETTER_REGISTERED,
      actorId: USER.id,
      payload: { letterId: LETTER, projectId: PROJ },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    expect(rows.syncContextByHost).toHaveBeenCalledWith(
      { letterId: LETTER },
      { projectId: PROJ, nodeId: null },
      expect.anything(),
    );

    // Транзиентная ошибка 40P01 внутри recalcRowBatch пробрасывается наверх для ретрая BullMQ.
    rows.findById.mockRejectedValueOnce({ code: '40P01' });
    await expect(
      handler.handle({
        id: 'e4',
        type: REGISTRY_EVENTS.ARCHIVED,
        actorId: USER.id,
        payload: { registryId: REG },
        createdAt: '2026-12-24T00:00:00.000Z',
      }),
    ).rejects.toMatchObject({ code: '40P01' });

    // TASK_EVENTS.TYPE_CHANGED и PROJECT_EVENTS.UPDATED (visibility) пересчитывают parent и ВПР.
    formulaCells.bindingTargetsForChange.mockClear();
    rows.findActiveInScope.mockResolvedValue([]);
    await handler.handle({
      id: 'e5',
      type: TASK_EVENTS.TYPE_CHANGED,
      actorId: USER.id,
      payload: { taskId: LETTER },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    expect(formulaCells.bindingTargetsForChange).toHaveBeenCalledWith({
      targetKind: 'registry_kind',
      sourceKind: 'parent',
    });

    await handler.handle({
      id: 'e6',
      type: PROJECT_EVENTS.UPDATED,
      actorId: USER.id,
      payload: { projectId: PROJ, fields: ['visibility'] },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    expect(formulaCells.bindingTargetsForChange).toHaveBeenCalledWith({
      targetKind: 'registry_kind',
      sourceKind: 'registry_lookup',
    });
  });
});
