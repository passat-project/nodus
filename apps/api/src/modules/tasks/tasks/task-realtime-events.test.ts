import { describe, expect, it, vi } from 'vitest';
import { TASK_EVENTS } from '@nodus/contracts';

import { StageMover } from '../workflow/stage-mover.js';

describe('Realtime-события задач (#1452)', () => {
  it('StageMover.apply передаёт parentAudience и automation в STAGE_CHANGED и parentId в STATUS_CHANGED', async () => {
    const tasks = {
      stageKeyAt: vi.fn(async () => 'a0'),
      moveToStage: vi.fn(async () => void 0),
      parentAudienceIds: vi.fn(async () => ['parent-creator', 'parent-assignee']),
    };
    const eventBus = { emit: vi.fn(async () => void 0) };
    const mover = new StageMover(tasks as never, eventBus as never);

    await mover.apply(
      {} as never,
      {
        id: 'sub-1',
        number: 10,
        stageId: 'st-1',
        systemState: 'active',
        creatorId: 'sub-creator',
        assigneeId: 'sub-assignee',
        parentId: 'parent-1',
        completedAt: null,
        participants: [],
      },
      {
        id: 'st-2',
        name: 'На утверждении',
        systemState: 'done',
        outcome: null,
      },
      'sub-assignee',
      { transitionId: 'tr-1', cause: 'transition', automation: true },
    );

    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      TASK_EVENTS.STAGE_CHANGED,
      expect.objectContaining({
        taskId: 'sub-1',
        parentId: 'parent-1',
        parentAudience: ['parent-creator', 'parent-assignee'],
        automation: true,
      }),
      expect.anything(),
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      TASK_EVENTS.STATUS_CHANGED,
      expect.objectContaining({
        taskId: 'sub-1',
        parentId: 'parent-1',
        parentAudience: ['parent-creator', 'parent-assignee'],
      }),
      expect.anything(),
    );
  });
});
