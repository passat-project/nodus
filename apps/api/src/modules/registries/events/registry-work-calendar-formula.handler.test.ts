import { describe, expect, it, vi } from 'vitest';
import { CALENDAR_EVENTS, type DomainEvent } from '@nodus/contracts';

import { RegistryFormulaRecalcHandler } from './registry-formula-recalc.handler.js';

const EVENT: DomainEvent<Record<string, unknown>> = {
  id: 'ev-wc-reg-1',
  type: CALENDAR_EVENTS.WORK_CALENDAR_CHANGED,
  aggregateType: 'work_calendar',
  actorId: 'actor-1',
  payload: { year: 2026, actorId: 'actor-1' },
  createdAt: '2026-12-30T10:00:00.000Z',
};

describe('RegistryFormulaRecalcHandler — work_calendar (#2061)', () => {
  it('ставит событие calendar.work_calendar_changed в BullMQ-очередь при готовности', async () => {
    const queue = { isReady: vi.fn(() => true), enqueue: vi.fn().mockResolvedValue(undefined) };
    const formulaCells = { bindingTargetsForChange: vi.fn() };
    const handler = new RegistryFormulaRecalcHandler(
      {} as never,
      {} as never,
      formulaCells as never,
      undefined,
      queue as never,
    );
    await handler.handle(EVENT);
    expect(queue.enqueue).toHaveBeenCalledWith(EVENT);
    expect(formulaCells.bindingTargetsForChange).not.toHaveBeenCalled();
  });

  it('пересчитывает строки реестров с sourceKind work_calendar через processRecalc', async () => {
    const rows = { findActiveInScope: vi.fn().mockResolvedValue([]) };
    const formulaCells = {
      bindingTargetsForChange: vi
        .fn()
        .mockResolvedValue([{ targetKind: 'registry_kind', targetId: 'reg-1' }]),
    };
    const handler = new RegistryFormulaRecalcHandler(
      {} as never,
      rows as never,
      formulaCells as never,
    );
    await handler.processRecalc(EVENT);
    expect(formulaCells.bindingTargetsForChange).toHaveBeenCalledWith({
      targetKind: 'registry_kind',
      sourceKind: 'work_calendar',
    });
    expect(rows.findActiveInScope).toHaveBeenCalledWith(
      expect.objectContaining({ registryId: 'reg-1' }),
    );
  });
});
