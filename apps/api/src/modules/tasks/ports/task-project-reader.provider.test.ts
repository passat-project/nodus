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
});
