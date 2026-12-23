import { describe, expect, it, vi } from 'vitest';

import { TaskProjectReaderProvider } from './task-project-reader.provider.js';

/** Unit-тесты батч-методов `TaskProjectReaderProvider` для синхронизации очистки уведомлений. */
describe('TaskProjectReaderProvider (project/task lookup)', () => {
  it('возвращает идентификаторы живых задач проекта в taskIdsOfProject', async () => {
    const prisma = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: 't-1' }, { id: 't-2' }]),
    };
    const provider = new TaskProjectReaderProvider(prisma as never, {} as never);

    const ids = await provider.taskIdsOfProject('p-1');

    expect(ids).toEqual(['t-1', 't-2']);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('возвращает пустую карту для пустого списка taskIds без обращения к БД', async () => {
    const prisma = { $queryRaw: vi.fn() };
    const provider = new TaskProjectReaderProvider(prisma as never, {} as never);

    const map = await provider.projectIdsOf([]);

    expect(map.size).toBe(0);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('возвращает карту taskId -> projectId для батча задач в projectIdsOf', async () => {
    const prisma = {
      $queryRaw: vi.fn().mockResolvedValue([
        { id: 't-1', project_id: 'p-secret' },
        { id: 't-2', project_id: 'p-open' },
      ]),
    };
    const provider = new TaskProjectReaderProvider(prisma as never, {} as never);

    const map = await provider.projectIdsOf(['t-1', 't-1', 't-2']);

    expect(map).toEqual(
      new Map([
        ['t-1', 'p-secret'],
        ['t-2', 'p-open'],
      ]),
    );
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('делегирует activeTaskCountsByUsers, activeParticipantTaskIds и externalActiveTaskHolders с учётом видимости', async () => {
    const prisma = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      task: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const viewers = {
      resolve: vi.fn().mockResolvedValue({
        id: 'u-mgr',
        permissions: [],
        subordinateIds: [],
        visibleProjectIds: ['p-1'],
        hiddenProjectIds: [],
      }),
    };
    const actor = { id: 'u-mgr', permissions: [] };
    const providerWithViewers = new TaskProjectReaderProvider(
      prisma as never,
      {} as never,
      viewers as never,
    );
    const providerWithoutViewers = new TaskProjectReaderProvider(prisma as never, {} as never);

    await providerWithViewers.activeTaskCountsByUsers('p-1', ['u-1'], actor);
    await providerWithoutViewers.activeTaskCountsByUsers('p-1', ['u-1']);
    await providerWithViewers.activeParticipantTaskIds('p-1', ['u-1']);
    await providerWithViewers.activeParticipantTaskIdsByProjects(['p-1'], ['u-1']);
    await providerWithViewers.externalActiveTaskHolders('p-1', ['u-mgr'], actor);
    await providerWithoutViewers.externalActiveTaskHolders('p-1', ['u-mgr'], actor);

    expect(viewers.resolve).toHaveBeenCalledTimes(2);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(4);
    expect(prisma.task.findMany).toHaveBeenCalledTimes(2);
  });
});
