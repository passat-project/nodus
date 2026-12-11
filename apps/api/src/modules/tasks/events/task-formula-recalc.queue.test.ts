import { describe, expect, it, vi } from 'vitest';
import { CUSTOM_FIELD_EVENTS } from '@nodus/contracts';

import { TaskFormulaDefinitionHandler } from './formula-recalc.handler.js';
import { TaskFormulaRecalcQueue } from './task-formula-recalc.queue.js';

describe('TaskFormulaRecalcQueue и постановка из TaskFormulaDefinitionHandler (#1431)', () => {
  it('без REDIS_URL очередь не инициализируется и isReady() возвращает false', async () => {
    const prev = process.env.REDIS_URL;
    delete process.env.REDIS_URL;
    try {
      const logger = { setContext: vi.fn(), warn: vi.fn() };
      const queue = new TaskFormulaRecalcQueue(logger as never);
      queue.onModuleInit();
      expect(queue.isReady()).toBe(false);
      await expect(
        queue.enqueue({
          id: 'evt-1',
          type: CUSTOM_FIELD_EVENTS.DEFINITION_CHANGED,
          aggregateType: 'custom_field',
          aggregateId: 'f1',
          actorId: null,
          payload: {},
          createdAt: new Date().toISOString(),
        }),
      ).rejects.toThrow();
      await queue.onModuleDestroy();
    } finally {
      if (prev !== undefined) process.env.REDIS_URL = prev;
    }
  });

  it('делегирует массовый пересчёт в BullMQ вместо синхронного цикла, когда очередь готова', async () => {
    const txRunner = { run: vi.fn(), read: vi.fn() };
    const formulas = { recalcCells: vi.fn(), materializeBindings: vi.fn() };
    const cells = { numberByDefinitionId: vi.fn(), bindingTargetsForChange: vi.fn() };
    const logger = { setContext: vi.fn(), debug: vi.fn() };
    const queue = { isReady: () => true, enqueue: vi.fn().mockResolvedValue(undefined) };

    const handler = new TaskFormulaDefinitionHandler(
      txRunner as never,
      formulas as never,
      cells as never,
      logger as never,
      queue as never,
    );

    const event = {
      id: 'evt-mass-1',
      type: CUSTOM_FIELD_EVENTS.DEFINITION_CHANGED,
      aggregateType: 'custom_field',
      aggregateId: 'def-1',
      actorId: null,
      payload: {
        definitionId: '11111111-1111-4111-8111-111111111111',
        change: 'updated',
        fields: ['companyValue'],
        number: 7,
      },
      createdAt: new Date().toISOString(),
    };

    await handler.handle(event);
    expect(queue.enqueue).toHaveBeenCalledTimes(1);
    expect(queue.enqueue).toHaveBeenCalledWith(event);
    expect(txRunner.run).not.toHaveBeenCalled();
  });
});
