import { describe, expect, it } from 'vitest';

import { makeAdapter, sampleTask, TASK } from './task-workflow-adapter.fixtures.js';

describe('TaskWorkflowAdapter: ожидающие и держатели (#438)', () => {
  it('peopleOfRoles возвращает активных сотрудников ролей задачи и отфильтровывает уволенных', async () => {
    const { adapter, tasks, profiles } = makeAdapter();
    tasks.findWithParticipants.mockResolvedValueOnce({
      ...sampleTask,
      projectId: 'p1',
      confidential: false,
      participants: [
        { userId: 'co1', role: 'coexecutor' },
        { userId: 'co2', role: 'coexecutor' },
      ],
    } as never);
    profiles.filterActiveUserIds.mockImplementationOnce(async (ids: string[]) =>
      ids.filter((id) => id !== 'co2'),
    );

    await expect(
      adapter.peopleOfRoles({} as never, TASK, ['creator', 'coexecutor']),
    ).resolves.toEqual(['u1', 'co1']);
  });

  it('pressWaiting отдаёт всех waiting/returned для parallel и только первого для sequential', async () => {
    const { adapter, press } = makeAdapter();
    press.viewForRecord.mockResolvedValueOnce({
      completed: false,
      order: 'parallel',
      entries: [
        { userId: 'u2', state: 'waiting', order: 2 },
        { userId: 'u3', state: 'pressed', order: 0 },
        { userId: 'u1', state: 'returned', order: 1 },
      ],
    } as never);

    await expect(adapter.pressWaiting({} as never, TASK)).resolves.toEqual(['u1', 'u2']);

    press.viewForRecord.mockResolvedValueOnce({
      completed: false,
      order: 'sequential',
      entries: [
        { userId: 'u3', state: 'pressed', order: 0 },
        { userId: 'u2', state: 'waiting', order: 2 },
        { userId: 'u1', state: 'returned', order: 1 },
      ],
    } as never);

    await expect(adapter.pressWaiting({} as never, TASK)).resolves.toEqual(['u1']);

    // Деактивированный первый участник в `sequential` не блокирует следующего активного (DATA-18).
    const kit = makeAdapter();
    kit.press.viewForRecord.mockResolvedValueOnce({
      completed: false,
      order: 'sequential',
      entries: [
        { userId: 'u-fired', state: 'waiting', order: 1 },
        { userId: 'u-next', state: 'waiting', order: 2 },
      ],
    } as never);
    kit.profiles.filterActiveUserIds.mockResolvedValueOnce(['u-next']);
    await expect(kit.adapter.pressWaiting({} as never, TASK)).resolves.toEqual(['u-next']);
  });
});
