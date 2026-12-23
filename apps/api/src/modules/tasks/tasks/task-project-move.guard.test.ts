import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, type AuthUser } from '@nodus/contracts';

import {
  assertTaskProjectEditGuards,
  filterActiveTaskAudience,
} from './task-project-move.guard.js';

const USER: AuthUser = { id: 'u-1', email: 'u@nodus.by', displayName: 'User', permissions: [] };

/** Unit-тесты защит правки задачи закрытого проекта (оракул состава, nodeId, наблюдатели) (#1794). */
describe('assertTaskProjectEditGuards & filterActiveTaskAudience (#1794)', () => {
  const baseTask = {
    projectId: 'p-sec',
    nodeId: 'n-1',
    creatorId: 'u-member',
    assigneeId: 'u-1',
    participants: [{ userId: 'u-obs' }],
  };

  it('запрещает внешнему участнику смену assigneeId с 403 без оракула состава', async () => {
    const projects = {
      canActorManageTaskParticipants: vi.fn(async () => false),
      assertTaskProjectVisible: vi.fn(),
    };
    const assertMembers = vi.fn();

    await expect(
      assertTaskProjectEditGuards(
        projects as never,
        USER,
        baseTask,
        { assigneeId: 'u-member' },
        assertMembers,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    expect(assertMembers).not.toHaveBeenCalled();
  });

  it('при переносе в другой проект проверяет видимость проекта и всех участников включая наблюдателей', async () => {
    const projects = {
      canActorManageTaskParticipants: vi.fn(async () => true),
      assertTaskProjectVisible: vi.fn(async () => undefined),
    };
    const assertMembers = vi.fn(async () => undefined);

    await assertTaskProjectEditGuards(
      projects as never,
      USER,
      baseTask,
      { projectId: 'p-next' },
      assertMembers,
    );

    expect(projects.assertTaskProjectVisible).toHaveBeenCalledWith(USER, 'p-next', undefined);
    expect(assertMembers).toHaveBeenCalledWith(
      USER,
      'p-next',
      ['u-member', 'u-1', 'u-obs'],
      undefined,
    );
  });

  it('при переносе в папку без смены проекта требует видимость проекта', async () => {
    const projects = {
      assertTaskProjectVisible: vi.fn(async () => undefined),
    };
    await assertTaskProjectEditGuards(
      projects as never,
      USER,
      baseTask,
      { nodeId: 'n-2' },
      vi.fn(),
    );
    expect(projects.assertTaskProjectVisible).toHaveBeenCalledWith(USER, 'p-sec', undefined);
  });

  it('при снятии узла (nodeId: null) разрешает участнику/архиву без assertTaskProjectVisible и запрещает внешнему в закрытом проекте', async () => {
    const memberProjects = {
      visibilityOf: vi.fn(async () => 'secret' as const),
      usersWithRoles: vi.fn(async () => [USER.id]),
      assertTaskProjectVisible: vi.fn(async () => undefined),
    };
    await assertTaskProjectEditGuards(
      memberProjects as never,
      USER,
      baseTask,
      { nodeId: null },
      vi.fn(),
    );
    expect(memberProjects.assertTaskProjectVisible).not.toHaveBeenCalled();

    const outsiderProjects = {
      visibilityOf: vi.fn(async () => 'secret' as const),
      usersWithRoles: vi.fn(async () => ['u-member']),
      assertTaskProjectVisible: vi.fn(async () => undefined),
    };
    await expect(
      assertTaskProjectEditGuards(
        outsiderProjects as never,
        USER,
        baseTask,
        { nodeId: null },
        vi.fn(),
      ),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

    // Без оракула: даже если current.nodeId уже null, внешний получает тот же 403.
    await expect(
      assertTaskProjectEditGuards(
        outsiderProjects as never,
        USER,
        { ...baseTask, nodeId: null },
        { nodeId: null },
        vi.fn(),
      ),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
  });

  it('filterActiveTaskAudience сохраняет прямых участников для активной задачи и отсекает для закрытой', async () => {
    const projects = {
      visibilityOf: vi.fn(async () => 'secret'),
      usersWithRoles: vi.fn(async () => ['u-member']),
    };

    const active = await filterActiveTaskAudience(
      projects as never,
      { ...baseTask, systemState: 'active' },
      ['u-member', 'u-1', 'u-other'],
    );
    expect(active).toEqual(['u-member', 'u-1']);

    const closed = await filterActiveTaskAudience(
      projects as never,
      { ...baseTask, systemState: 'closed' },
      ['u-member', 'u-1', 'u-other'],
    );
    expect(closed).toEqual(['u-member']);
  });
});
