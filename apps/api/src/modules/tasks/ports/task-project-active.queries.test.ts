import { describe, expect, it, vi } from 'vitest';

import {
  queryActiveParticipantTaskIds,
  queryActiveTaskCountsByUsers,
  queryExternalActiveTaskHolders,
} from './task-project-active.queries.js';

/** Unit-тесты SQL/Prisma-запросов активных задач закрытых проектов (#1794). */
describe('task-project-active.queries (#1794)', () => {
  it('queryActiveTaskCountsByUsers: пустой список не дергает БД, непустой мапит user_id → cnt', async () => {
    const db = { $queryRaw: vi.fn() };
    expect(await queryActiveTaskCountsByUsers(db as never, 'p-1', [])).toEqual({});
    expect(db.$queryRaw).not.toHaveBeenCalled();

    db.$queryRaw.mockResolvedValueOnce([
      { user_id: 'u-1', cnt: 3 },
      { user_id: 'u-2', cnt: 1 },
    ]);
    const counts = await queryActiveTaskCountsByUsers(db as never, 'p-1', ['u-1', 'u-1', 'u-2']);
    expect(counts).toEqual({ 'u-1': 3, 'u-2': 1 });
    expect(db.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('queryActiveParticipantTaskIds: собирает Map<userId, Set<taskId>> и пропускает пустой ввод', async () => {
    const db = { $queryRaw: vi.fn() };
    expect((await queryActiveParticipantTaskIds(db as never, 'p-1', [])).size).toBe(0);
    expect(db.$queryRaw).not.toHaveBeenCalled();

    db.$queryRaw.mockResolvedValueOnce([
      { project_id: 'p-1', user_id: 'u-1', task_id: 't-1' },
      { project_id: 'p-1', user_id: 'u-1', task_id: 't-2' },
      { project_id: 'p-1', user_id: 'u-2', task_id: 't-2' },
    ]);
    const map = await queryActiveParticipantTaskIds(db as never, 'p-1', ['u-1', 'u-2']);
    expect([...(map.get('u-1') ?? [])]).toEqual(['t-1', 't-2']);
    expect([...(map.get('u-2') ?? [])]).toEqual(['t-2']);
  });

  it('queryExternalActiveTaskHolders: исключает участников проекта и группирует активные задачи по внешнему', async () => {
    const db = {
      task: {
        findMany: vi.fn(async () => [
          {
            id: 't-10',
            number: 10,
            title: 'Собеседование',
            creatorId: 'u-member',
            assigneeId: 'u-ext-1',
            participants: [{ userId: 'u-ext-2' }, { userId: 'u-member' }],
          },
          {
            id: 't-11',
            number: 11,
            title: 'Оффер',
            creatorId: 'u-ext-1',
            assigneeId: 'u-member',
            participants: [],
          },
        ]),
      },
    };

    const holders = await queryExternalActiveTaskHolders(db as never, 'p-1', ['u-member'], {
      id: { not: 'none' },
    });

    expect(holders).toEqual([
      {
        userId: 'u-ext-1',
        tasks: [
          { id: 't-10', number: 10, title: 'Собеседование' },
          { id: 't-11', number: 11, title: 'Оффер' },
        ],
      },
      {
        userId: 'u-ext-2',
        tasks: [{ id: 't-10', number: 10, title: 'Собеседование' }],
      },
    ]);
  });
});
