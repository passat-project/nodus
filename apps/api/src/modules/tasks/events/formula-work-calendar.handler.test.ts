import { describe, expect, it, vi } from 'vitest';
import { CALENDAR_EVENTS, type DomainEvent } from '@nodus/contracts';

import { TaskWorkCalendarFormulaHandler } from './formula-work-calendar.handler.js';

const EVENT: DomainEvent<Record<string, unknown>> = {
  id: 'ev-wc-1',
  type: CALENDAR_EVENTS.WORK_CALENDAR_CHANGED,
  aggregateType: 'work_calendar',
  actorId: 'actor-1',
  payload: { year: 2026, actorId: 'actor-1' },
  createdAt: '2026-12-30T10:00:00.000Z',
};

describe('TaskWorkCalendarFormulaHandler (#2061)', () => {
  it('ставит событие в BullMQ-очередь, когда очередь готова', async () => {
    const queue = { isReady: vi.fn(() => true), enqueue: vi.fn().mockResolvedValue(undefined) };
    const cells = { bindingTargetsForChange: vi.fn(), dependentCellsByDepKey: vi.fn() };
    const logger = { setContext: vi.fn(), debug: vi.fn() };
    const handler = new TaskWorkCalendarFormulaHandler(
      {} as never,
      {} as never,
      cells as never,
      logger as never,
      queue as never,
    );

    await handler.handle(EVENT);
    expect(queue.enqueue).toHaveBeenCalledWith(EVENT);
    expect(cells.bindingTargetsForChange).not.toHaveBeenCalled();
  });

  it('пересчитывает привязки с work_calendar и собственные ячейки по dep_key work_calendar', async () => {
    const findMany = vi.fn().mockResolvedValue([{ id: 'task-1', typeId: 'type-overtime' }]);
    const txRunner = {
      read: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({ task: { findMany } })),
      runRetryable: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})),
    };
    const formulas = {
      materializeBindings: vi.fn().mockResolvedValue(undefined),
      recalcCells: vi.fn().mockResolvedValue(undefined),
    };
    const cells = {
      bindingTargetsForChange: vi
        .fn()
        .mockResolvedValue([{ targetKind: 'process_type', targetId: 'type-overtime' }]),
      dependentCellsByDepKey: vi.fn().mockResolvedValue([
        { cellId: 'c1', hostKind: 'task', hostId: 'task-2', fieldId: 'f1' },
        { cellId: 'c2', hostKind: 'letter', hostId: 'letter-1', fieldId: 'f2' },
      ]),
    };
    const logger = { setContext: vi.fn(), debug: vi.fn() };
    const handler = new TaskWorkCalendarFormulaHandler(
      txRunner as never,
      formulas as never,
      cells as never,
      logger as never,
    );

    await handler.handle(EVENT);
    expect(cells.bindingTargetsForChange).toHaveBeenCalledWith({
      targetKind: 'process_type',
      sourceKind: 'work_calendar',
    });
    expect(formulas.materializeBindings).toHaveBeenCalledWith(
      expect.anything(),
      'actor-1',
      'task-1',
      {
        placeId: 'type-overtime',
      },
    );
    expect(cells.dependentCellsByDepKey).toHaveBeenCalledWith('work_calendar');
    expect(formulas.recalcCells).toHaveBeenCalledTimes(1);
    expect(formulas.recalcCells).toHaveBeenCalledWith(
      expect.anything(),
      'actor-1',
      'task-2',
      [],
      1,
    );
  });
});
