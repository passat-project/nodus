import { describe, expect, it, vi } from 'vitest';
import { CALENDAR_EVENTS, type DomainEvent } from '@nodus/contracts';

import { ProjectWorkCalendarFormulaHandler } from './project-work-calendar-formula.handler.js';

const EVENT: DomainEvent<Record<string, unknown>> = {
  id: 'ev-wc-proj-1',
  type: CALENDAR_EVENTS.WORK_CALENDAR_CHANGED,
  aggregateType: 'work_calendar',
  actorId: 'actor-1',
  payload: { year: 2026, actorId: 'actor-1' },
  createdAt: '2026-12-30T10:00:00.000Z',
};

describe('ProjectWorkCalendarFormulaHandler (#2061)', () => {
  it('ставит событие в BullMQ-очередь, когда очередь готова', async () => {
    const queue = { isReady: vi.fn(() => true), enqueue: vi.fn().mockResolvedValue(undefined) };
    const cells = { bindingTargetsForChange: vi.fn(), dependentCellsByDepKey: vi.fn() };
    const logger = { setContext: vi.fn(), debug: vi.fn() };
    const handler = new ProjectWorkCalendarFormulaHandler(
      {} as never,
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

  it('пересчитывает привязки и собственные ячейки проектов и папок с work_calendar', async () => {
    const projectFindMany = vi.fn().mockResolvedValue([{ id: 'proj-1', typeId: 'pt-1' }]);
    const nodeFindMany = vi
      .fn()
      .mockResolvedValue([{ id: 'node-1', projectId: 'proj-1', kindId: 'nk-1' }]);
    const txRunner = {
      read: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({ project: { findMany: projectFindMany }, projectNode: { findMany: nodeFindMany } }),
      ),
      run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})),
      runRetryable: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})),
    };
    const formulas = {
      materializeBindings: vi.fn().mockResolvedValue(undefined),
      recalcProjectCells: vi.fn().mockResolvedValue(undefined),
      recalcNodes: vi.fn().mockResolvedValue(undefined),
      lockProjects: vi.fn().mockResolvedValue(undefined),
    };
    const nodes = {
      listByIds: vi.fn().mockResolvedValue([{ id: 'node-2', projectId: 'proj-1' }]),
    };
    const cells = {
      bindingTargetsForChange: vi
        .fn()
        .mockResolvedValueOnce([{ targetKind: 'project_type', targetId: 'pt-1' }])
        .mockResolvedValueOnce([{ targetKind: 'node_kind', targetId: 'nk-1' }]),
      dependentCellsByDepKey: vi.fn().mockResolvedValue([
        { cellId: 'c1', hostKind: 'project', hostId: 'proj-2', fieldId: 'f1' },
        { cellId: 'c2', hostKind: 'node', hostId: 'node-2', fieldId: 'f2' },
      ]),
    };
    const logger = { setContext: vi.fn(), debug: vi.fn() };
    const handler = new ProjectWorkCalendarFormulaHandler(
      txRunner as never,
      formulas as never,
      nodes as never,
      cells as never,
      logger as never,
    );

    await handler.handle(EVENT);
    expect(formulas.materializeBindings).toHaveBeenCalledTimes(2);
    expect(formulas.recalcProjectCells).toHaveBeenCalledWith(
      expect.anything(),
      'actor-1',
      'proj-2',
      [],
      1,
    );
    expect(formulas.recalcNodes).toHaveBeenCalledWith(
      expect.anything(),
      'actor-1',
      'proj-1',
      ['node-2'],
      1,
    );
  });
});
