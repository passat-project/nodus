import { describe, expect, it, vi } from 'vitest';
import { CUSTOM_FIELD_EVENTS, PROJECT_EVENTS, REGISTRY_EVENTS } from '@nodus/contracts';

import { RegistryFormulaRecalcHandler } from './registry-formula-recalc.handler.js';

describe('RegistryFormulaRecalcHandler.processRecalc (#1431)', () => {
  it('выполняет пересчёт по ROW_UPDATED, DEFINITION_CHANGED и контекстному событию', async () => {
    const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<void>) => fn({})) };
    const rows = {
      findActiveInScope: vi.fn(async () => []),
      syncContextByHost: vi.fn(async () => undefined),
    };
    const formulaCells = {
      bindingTargetsForChange: vi.fn(async () => [{ targetId: 'reg-target' }]),
    };
    const handler = new RegistryFormulaRecalcHandler(
      txRunner as never,
      rows as never,
      formulaCells as never,
    );

    await handler.processRecalc({
      id: 'e1',
      type: REGISTRY_EVENTS.ROW_UPDATED,
      aggregateType: 'registry_row',
      aggregateId: 'r1',
      actorId: null,
      payload: { registryId: 'reg-src' },
      createdAt: new Date().toISOString(),
    });
    await handler.processRecalc({
      id: 'e2',
      type: CUSTOM_FIELD_EVENTS.DEFINITION_CHANGED,
      aggregateType: 'custom_field',
      aggregateId: 'd1',
      actorId: null,
      payload: {
        definitionId: '11111111-1111-4111-8111-111111111111',
        change: 'updated',
        fields: ['defaultFormula'],
      },
      createdAt: new Date().toISOString(),
    });
    await handler.processRecalc({
      id: 'e3',
      type: PROJECT_EVENTS.UPDATED,
      aggregateType: 'project',
      aggregateId: 'p1',
      actorId: null,
      payload: { projectId: 'p1' },
      createdAt: new Date().toISOString(),
    });

    expect(formulaCells.bindingTargetsForChange).toHaveBeenCalledTimes(3);
    expect(rows.findActiveInScope).toHaveBeenCalledTimes(3);
  });
});
