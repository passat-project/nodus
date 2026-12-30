import { describe, expect, it, vi } from 'vitest';
import { CALENDAR_EVENTS, type DomainEvent } from '@nodus/contracts';

import { LetterWorkCalendarFormulaHandler } from './letter-work-calendar-formula.handler.js';

const EVENT: DomainEvent<Record<string, unknown>> = {
  id: 'ev-wc-letter-1',
  type: CALENDAR_EVENTS.WORK_CALENDAR_CHANGED,
  aggregateType: 'work_calendar',
  actorId: 'actor-1',
  payload: { year: 2026, actorId: 'actor-1' },
  createdAt: '2026-12-30T10:00:00.000Z',
};

describe('LetterWorkCalendarFormulaHandler (#2061)', () => {
  it('ставит событие в BullMQ-очередь, когда очередь готова', async () => {
    const queue = { isReady: vi.fn(() => true), enqueue: vi.fn().mockResolvedValue(undefined) };
    const cells = { bindingTargetsForChange: vi.fn(), dependentCellsByDepKey: vi.fn() };
    const logger = { setContext: vi.fn(), debug: vi.fn() };
    const handler = new LetterWorkCalendarFormulaHandler(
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

  it('пересчитывает привязки писем и собственные ячейки по ключу work_calendar', async () => {
    const findMany = vi.fn().mockResolvedValue([{ id: 'letter-1', typeId: 'type-in' }]);
    const txRunner = {
      read: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({ letter: { findMany } })),
      runRetryable: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})),
    };
    const formulas = {
      materializeBindings: vi.fn().mockResolvedValue(undefined),
      recalcCells: vi.fn().mockResolvedValue(undefined),
    };
    const cells = {
      bindingTargetsForChange: vi
        .fn()
        .mockResolvedValue([{ targetKind: 'process_type', targetId: 'type-in' }]),
      dependentCellsByDepKey: vi.fn().mockResolvedValue([
        { cellId: 'c1', hostKind: 'letter', hostId: 'letter-2', fieldId: 'f1' },
        { cellId: 'c2', hostKind: 'task', hostId: 'task-1', fieldId: 'f2' },
      ]),
    };
    const logger = { setContext: vi.fn(), debug: vi.fn() };
    const handler = new LetterWorkCalendarFormulaHandler(
      txRunner as never,
      formulas as never,
      cells as never,
      logger as never,
    );

    await handler.handle(EVENT);
    expect(formulas.materializeBindings).toHaveBeenCalledWith(
      expect.anything(),
      'actor-1',
      'letter-1',
      'type-in',
    );
    expect(formulas.recalcCells).toHaveBeenCalledTimes(1);
    expect(formulas.recalcCells).toHaveBeenCalledWith(
      expect.anything(),
      'actor-1',
      'letter-2',
      [],
      1,
    );
  });
});
