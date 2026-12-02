import { describe, expect, it, vi } from 'vitest';
import { TASK_EVENTS } from '@nodus/contracts';

import { TaskHoldersService } from './task-holders.service.js';

/** Unit-тесты пересчёта проекции `task_action_holders` (#438). */
describe('TaskHoldersService (#438)', () => {
  const TASK_ID = '11111111-1111-4111-8111-111111111111';
  const U1 = '22222222-2222-4222-8222-222222222221';
  const U2 = '22222222-2222-4222-8222-222222222222';

  function setup() {
    const holders = {
      findTaskState: vi.fn().mockResolvedValue({ id: TASK_ID, deletedAt: null }),
      replaceHolders: vi.fn().mockResolvedValue({ added: [U1], removed: [U2] }),
      hasAny: vi.fn().mockResolvedValue(true),
      liveAllPage: vi.fn().mockResolvedValue([]),
    };
    const engine = { awaiting: vi.fn().mockResolvedValue([U1]) };
    const eventBus = { emit: vi.fn().mockResolvedValue(undefined) };
    const service = new TaskHoldersService(
      holders as never,
      engine as never,
      undefined,
      eventBus as never,
    );
    return { service, holders, engine, eventBus };
  }

  it('пересчитывает держателей и эмитит task.holders_changed только при изменении состава', async () => {
    const { service, holders, engine, eventBus } = setup();
    const diff = await service.recompute({} as never, TASK_ID);
    expect(diff).toEqual({ added: [U1], removed: [U2] });
    expect(engine.awaiting).toHaveBeenCalledWith({}, TASK_ID, 'task');
    expect(holders.replaceHolders).toHaveBeenCalledWith({}, TASK_ID, [U1]);
    expect(eventBus.emit).toHaveBeenCalledWith(
      {},
      TASK_EVENTS.HOLDERS_CHANGED,
      { taskId: TASK_ID, audience: [U1, U2] },
      { aggregateType: 'task', aggregateId: TASK_ID },
    );

    // Повтор без диффа событие не эмитит (идемпотентность).
    eventBus.emit.mockClear();
    holders.replaceHolders.mockResolvedValueOnce({ added: [], removed: [] });
    await service.recompute({} as never, TASK_ID);
    expect(eventBus.emit).not.toHaveBeenCalled();
  });

  it('для мягко удалённой задачи очищает всех держателей без вызова движка', async () => {
    const { service, holders, engine } = setup();
    holders.findTaskState.mockResolvedValueOnce({ id: TASK_ID, deletedAt: new Date() });
    await service.recompute({} as never, TASK_ID);
    expect(engine.awaiting).not.toHaveBeenCalled();
    expect(holders.replaceHolders).toHaveBeenCalledWith({}, TASK_ID, []);
  });
});
