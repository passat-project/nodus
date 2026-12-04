import { describe, expect, it } from 'vitest';

import { makeAdapter, sampleTask, TASK } from './task-workflow-adapter.fixtures.js';

describe('TaskWorkflowAdapter: ожидающие и держатели (#438)', () => {
  it('peopleOfRoles фильтрует уволенных и скрывает project_manager на конфиденциальной задаче', async () => {
    const { adapter, tasks, projects, profiles } = makeAdapter();
    tasks.findWithParticipants.mockResolvedValueOnce({
      ...sampleTask,
      projectId: 'p1',
      confidential: false,
    } as never);
    projects.usersWithRoles.mockResolvedValueOnce(['pm1', 'pm2']);
    profiles.filterActiveUserIds.mockImplementationOnce(async (ids: string[]) =>
      ids.filter((id) => id !== 'pm2'),
    );

    await expect(
      adapter.peopleOfRoles({} as never, TASK, ['creator', 'project_manager']),
    ).resolves.toEqual(['u1', 'pm1']);
    expect(projects.usersWithRoles).toHaveBeenCalledWith(
      'p1',
      ['manager', 'assistant'],
      expect.anything(),
    );

    tasks.findWithParticipants.mockResolvedValueOnce({
      ...sampleTask,
      projectId: 'p1',
      confidential: true,
    } as never);
    projects.usersWithRoles.mockClear();

    await expect(
      adapter.peopleOfRoles({} as never, TASK, ['creator', 'project_manager']),
    ).resolves.toEqual(['u1']);
    expect(projects.usersWithRoles).not.toHaveBeenCalled();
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
