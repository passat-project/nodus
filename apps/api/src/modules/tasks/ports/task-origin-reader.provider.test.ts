import { describe, expect, it, vi } from 'vitest';

import { TaskOriginReaderProvider } from './task-origin-reader.provider.js';

const T1 = '10000000-0000-4000-8000-000000000001';
const T2 = '10000000-0000-4000-8000-000000000002';
const SUB = '10000000-0000-4000-8000-000000000003';
const L1 = '20000000-0000-4000-8000-000000000001';

describe('TaskOriginReaderProvider (#465): statsForSource и rootLetterOriginOf', () => {
  it('statsForSource считает total, closed по финальной стадии и суммарные минуты с подзадачами', async () => {
    const origins = {
      createdTasks: vi.fn().mockResolvedValue([
        { id: T1, systemState: 'closed', spentMinutes: 10 },
        { id: T2, systemState: 'active', spentMinutes: 15 },
      ]),
    };
    const tasks = {
      spentWithSubtasks: vi.fn().mockResolvedValue(
        new Map([
          [T1, 90],
          [T2, 30],
        ]),
      ),
    };
    const provider = new TaskOriginReaderProvider(
      origins as never,
      tasks as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    expect(await provider.statsForSource({ kind: 'letter', id: L1 })).toEqual({
      total: 2,
      closed: 1,
      spentMinutes: 120,
    });

    origins.createdTasks.mockResolvedValueOnce([]);
    expect(await provider.statsForSource({ kind: 'letter', id: L1 })).toEqual({
      total: 0,
      closed: 0,
      spentMinutes: 0,
    });
  });

  it('rootLetterOriginOf поднимается от подзадачи к родительскому поручению и защищается от цикла', async () => {
    const origins = {
      originOf: vi
        .fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ sourceKind: 'letter', sourceId: L1 }),
    };
    const prisma = {
      task: {
        findUnique: vi.fn().mockResolvedValueOnce({ parentId: T1 }),
      },
    };
    const provider = new TaskOriginReaderProvider(
      origins as never,
      {} as never,
      {} as never,
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
    );

    expect(await provider.rootLetterOriginOf(SUB)).toBe(L1);

    // Если родителя нет — возвращает null; если есть цикл — не зацикливается.
    origins.originOf.mockResolvedValue(null);
    prisma.task.findUnique.mockResolvedValueOnce({ parentId: SUB });
    expect(await provider.rootLetterOriginOf(SUB)).toBeNull();

    prisma.task.findUnique.mockResolvedValueOnce({ parentId: null });
    expect(await provider.rootLetterOriginOf(T2)).toBeNull();
  });
});
