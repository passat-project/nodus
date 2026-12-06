import { describe, expect, it, vi } from 'vitest';

import { TaskHoldersRepository } from './task-holders.repository.js';

describe('TaskHoldersRepository (#438)', () => {
  it('выбирает пачки задач по пользователю, маршрутам, проекту и акторам', async () => {
    const prisma = {
      taskActionHolder: {
        findFirst: vi.fn().mockResolvedValue({ taskId: 't1' }),
        findMany: vi.fn().mockResolvedValue([{ taskId: 't1' }, { taskId: 't2' }]),
      },
      task: {
        findUnique: vi.fn().mockResolvedValue({ id: 't1', deletedAt: null }),
        findMany: vi.fn().mockResolvedValue([{ id: 't1' }]),
      },
    };
    const repo = new TaskHoldersRepository(prisma as never);

    expect(await repo.hasAny()).toBe(true);
    expect(await repo.findTaskState('t1')).toEqual({ id: 't1', deletedAt: null });
    expect(await repo.taskIdsByUser('u1')).toEqual(['t1', 't2']);
    expect(await repo.liveAllPage('t0', 10)).toEqual([{ id: 't1' }]);
    expect(await repo.liveByWorkflowPage('w1', 't0', 10)).toEqual([{ id: 't1' }]);
    expect(await repo.liveByWorkflowsPage([], null, 10)).toEqual([]);
    expect(await repo.liveByWorkflowsPage(['w1'], 't0', 10)).toEqual([{ id: 't1' }]);
    expect(await repo.liveByProjectPage('p1', 't0', 10)).toEqual([{ id: 't1' }]);
    expect(await repo.liveByActorsPage([], null, 10)).toEqual([]);
    expect(await repo.liveByActorsPage(['u1', 'u1'], 't0', 10)).toEqual([{ id: 't1' }]);
  });
});
