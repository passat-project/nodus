import { describe, expect, it, vi } from 'vitest';
import { CUSTOM_FIELD_EVENTS, REGISTRY_EVENTS } from '@nodus/contracts';

import { RegistryFormulaRecalcHandler } from './registry-formula-recalc.handler.js';
import { RegistryFormulaRecalcQueue } from './registry-formula-recalc.queue.js';

describe('RegistryFormulaRecalcQueue и постановка из RegistryFormulaRecalcHandler (#1431)', () => {
  it('без REDIS_URL очередь остаётся неготовой (fallback на синхронный режим в тестах)', async () => {
    const prev = process.env.REDIS_URL;
    delete process.env.REDIS_URL;
    try {
      const queue = new RegistryFormulaRecalcQueue();
      queue.onModuleInit();
      expect(queue.isReady()).toBe(false);
      await queue.onModuleDestroy();
    } finally {
      if (prev !== undefined) process.env.REDIS_URL = prev;
    }
  });

  it('синхронно сбрасывает кэш доступа, а массовый пересчёт ВПР ставит в BullMQ', async () => {
    const txRunner = { run: vi.fn() };
    const rows = { findActiveInScope: vi.fn(), syncContextByHost: vi.fn() };
    const formulaCells = { bindingTargetsForChange: vi.fn() };
    const access = { invalidateCache: vi.fn() };
    const queue = { isReady: () => true, enqueue: vi.fn().mockResolvedValue(undefined) };

    const handler = new RegistryFormulaRecalcHandler(
      txRunner as never,
      rows as never,
      formulaCells as never,
      access as never,
      queue as never,
    );

    const rowEvent = {
      id: 'evt-reg-1',
      type: REGISTRY_EVENTS.ROW_UPDATED,
      aggregateType: 'registry_row',
      aggregateId: 'row-1',
      actorId: null,
      payload: { registryId: 'reg-1' },
      createdAt: new Date().toISOString(),
    };
    await handler.handle(rowEvent);
    expect(access.invalidateCache).toHaveBeenCalledWith('reg-1');
    expect(queue.enqueue).toHaveBeenCalledWith(rowEvent);
    expect(formulaCells.bindingTargetsForChange).not.toHaveBeenCalled();

    const defEvent = {
      id: 'evt-def-1',
      type: CUSTOM_FIELD_EVENTS.DEFINITION_CHANGED,
      aggregateType: 'custom_field',
      aggregateId: 'f1',
      actorId: null,
      payload: {},
      createdAt: new Date().toISOString(),
    };
    await handler.handle(defEvent);
    expect(queue.enqueue).toHaveBeenCalledWith(defEvent);
  });
});
