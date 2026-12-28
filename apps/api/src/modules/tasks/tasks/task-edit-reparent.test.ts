import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, type AuthUser } from '@nodus/contracts';

import { TaskEditService } from './task-edit.service.js';
import { lockEditTargets } from './task-lock.helper.js';
import {
  queryParticipantsByTaskIds,
  querySubtreeProjectIds,
  queryVisibleRefsAmong,
  syncTimeEntriesProjectMany,
  updateTasksPlaceBulk,
} from './tasks-tree.queries.js';

const TX = { tx: true } as never;
const USER = { id: 'alice', permissions: [] } as unknown as AuthUser;

/** Собирает минимальный стенд `TaskEditService` для проверки смены родителя и TOCTOU (#1965). */
function setupEdit(
  overrides: {
    row?: Record<string, unknown>;
    projects?: Record<string, unknown>;
  } = {},
) {
  const activeRow = {
    id: 't1',
    number: 7,
    typeId: 'tp1',
    stageId: 's1',
    systemState: 'active',
    parentId: null as string | null,
    projectId: null as string | null,
    nodeId: null as string | null,
    creatorId: 'alice',
    assigneeId: 'alice',
    participants: [],
    ...overrides.row,
  };
  const projects = {
    visibilityOf: vi.fn(async () => 'open'),
    projectTaskRights: vi.fn(async () => ({ supervisor: false })),
    assertTaskProjectVisible: vi.fn(async () => void 0),
    assertProjectAttachable: vi.fn(async () => void 0),
    assertMembersAllowed: vi.fn(async () => void 0),
    lockProject: vi.fn(async () => ({ visibility: 'open', status: 'active' })),
    lockNodeStructure: vi.fn(async () => void 0),
    ...overrides.projects,
  };
  const repo = {
    lock: vi.fn(async () => void 0),
    lockMany: vi.fn(async () => void 0),
    lockTree: vi.fn(async () => void 0),
    findWithParticipants: vi.fn(async () => activeRow),
  };
  const query = { visibleRow: vi.fn(async () => activeRow) };
  const tasksSvc = {
    listItem: vi.fn(async () => ({ id: 't1' })),
    assertActiveUsers: vi.fn(),
    assertCanEditParent: vi.fn(),
  };
  const writer = { apply: vi.fn(async () => ({ customFieldChanges: [] })) };
  const service = new TaskEditService(
    {
      run: vi.fn(async (fn: (tx: unknown) => unknown) => fn(TX)),
      runRetryable: vi.fn(async (fn: (tx: unknown) => unknown) => fn(TX)),
    } as never,
    repo as never,
    query as never,
    tasksSvc as never,
    writer as never,
    { recalcOwnAfterValuesChange: vi.fn() } as never,
    { supplement: vi.fn(async (roles: Set<string>) => roles) } as never,
    projects as never,
    { execute: vi.fn() } as never,
    { findLiveStage: vi.fn() } as never,
    { ensureForStage: vi.fn(), syncRemoved: vi.fn(), syncAdded: vi.fn() } as never,
    { assertChange: vi.fn(async () => void 0) } as never,
  );
  return { service, query, tasksSvc, writer, activeRow };
}

describe('TaskEditService.update: смена родителя, TOCTOU и защита закрытых проектов (#1965)', () => {
  it('запрещает смену/открепление родителя у закрытой задачи (409 TASK_CLOSED_REPARENT) и у закрытого родителя (409 TASK_PARENT_CLOSED)', async () => {
    const closedTask = setupEdit({ row: { systemState: 'closed', parentId: 'p-old' } });
    await expect(closedTask.service.update(USER, 't1', { parentId: null })).rejects.toMatchObject({
      code: 'TASK_CLOSED_REPARENT',
    });

    const closedParent = setupEdit({ row: { systemState: 'active', parentId: 'p-old' } });
    closedParent.tasksSvc.assertCanEditParent.mockResolvedValueOnce({
      projectId: null,
      nodeId: null,
      systemState: 'closed',
    });
    await expect(closedParent.service.update(USER, 't1', { parentId: null })).rejects.toMatchObject(
      {
        code: 'TASK_PARENT_CLOSED',
      },
    );
  });

  it('наследует projectId/nodeId нового родителя и отклоняет расходящийся projectId (422)', async () => {
    const kit = setupEdit({ row: { projectId: null, nodeId: null } });
    kit.tasksSvc.assertCanEditParent.mockResolvedValue({
      projectId: 'p-new',
      nodeId: 'n-new',
      systemState: 'active',
    });

    await kit.service.update(USER, 't1', { parentId: 'parent-1' });
    expect(kit.writer.apply).toHaveBeenCalledWith(
      TX,
      USER,
      expect.anything(),
      expect.objectContaining({ parentId: 'parent-1', projectId: 'p-new', nodeId: 'n-new' }),
      expect.arrayContaining(['parentId', 'projectId', 'nodeId']),
      expect.anything(),
    );

    const mismatch = setupEdit({ row: { projectId: 'p-old' } });
    mismatch.tasksSvc.assertCanEditParent.mockResolvedValue({
      projectId: 'p-new',
      nodeId: 'n-new',
      systemState: 'active',
    });
    await expect(
      mismatch.service.update(USER, 't1', { parentId: 'parent-1', projectId: 'p-old' }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('TOCTOU: при body.parentId === row.parentId, если fresh.parentId изменился до tx — 409 CONFLICT', async () => {
    const kit = setupEdit({ row: { parentId: 'p-1' } });
    kit.query.visibleRow
      .mockResolvedValueOnce(kit.activeRow)
      .mockResolvedValueOnce({ ...kit.activeRow, systemState: 'closed', parentId: 'p-2' });

    await expect(kit.service.update(USER, 't1', { parentId: 'p-1' })).rejects.toMatchObject({
      code: 'CONFLICT',
    });
  });

  it('для внешнего участника закрытого проекта { parentId, nodeId } всегда даёт 403 без оракула nodeId', async () => {
    const kit = setupEdit({
      row: { projectId: 'p-sec', nodeId: 'n-a' },
      projects: {
        visibilityOf: vi.fn(async () => 'secret'),
        usersWithRoles: vi.fn(async () => ['other-member']),
      },
    });
    kit.tasksSvc.assertCanEditParent.mockResolvedValue({
      projectId: 'p-sec',
      nodeId: 'n-b',
      systemState: 'active',
    });

    await expect(
      kit.service.update(USER, 't1', { parentId: 'parent-1', nodeId: null }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('lockEditTargets и tasks-tree.queries (#1965)', () => {
  it('lockEditTargets блокирует поддерево с LIMIT 501 только при смене места и режет > 500 до lockMany', async () => {
    const lockProjects = vi.fn(async () => new Map());
    const projects = { lockNodeStructure: vi.fn(async () => void 0) };
    const repo = {
      lock: vi.fn(async () => void 0),
      lockMany: vi.fn(async () => void 0),
      lockTree: vi.fn(async () => void 0),
      findLiveDescendants: vi.fn(async () => [{ id: 'c-1' }, { id: 'c-2' }]),
    };

    await lockEditTargets(
      TX,
      { projects: projects as never, repo: repo as never },
      't-1',
      { projectId: 'pr-1', nodeId: null, parentId: 'p-old' },
      { parentId: 'p-new', nodeId: 'n-1' },
      lockProjects,
      ['pr-2'],
    );
    expect(repo.findLiveDescendants).toHaveBeenCalledWith(TX, 't-1', 501);
    expect(repo.lockMany).toHaveBeenCalledWith(TX, ['t-1', 'p-new', 'p-old', 'c-1', 'c-2']);

    repo.findLiveDescendants.mockClear();
    repo.lockMany.mockClear();
    await lockEditTargets(
      TX,
      { projects: projects as never, repo: repo as never },
      't-1',
      { projectId: 'pr-1', nodeId: 'n-1', parentId: 'p-old' },
      { parentId: 'p-new' },
      lockProjects,
    );
    expect(repo.findLiveDescendants).not.toHaveBeenCalled();

    repo.findLiveDescendants.mockResolvedValueOnce(
      Array.from({ length: 501 }, (_, i) => ({ id: `d-${i}` })),
    );
    await expect(
      lockEditTargets(
        TX,
        { projects: projects as never, repo: repo as never },
        't-1',
        { projectId: 'pr-1', nodeId: null, parentId: null },
        { parentId: 'p-new', projectId: 'pr-2' },
        lockProjects,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
    expect(repo.lockMany).toHaveBeenCalledTimes(1);
  });

  it('батч-хелперы tasks-tree.queries корректно обрабатывают пустые и непустые наборы', async () => {
    const updateMany = vi.fn(async () => ({ count: 2 }));
    const updateTimeEntries = vi.fn(async () => ({ count: 2 }));
    const findParticipants = vi.fn(async () => [
      { taskId: 'c1', userId: 'u1' },
      { taskId: 'c1', userId: 'u2' },
    ]);
    const findTasks = vi.fn(async () => [{ id: 't1', number: 1, title: 'Задача' }]);
    const queryRaw = vi.fn(async () => [{ project_id: 'pr-1' }, { project_id: 'pr-2' }]);
    const tx = {
      task: { updateMany, findMany: findTasks },
      timeEntry: { updateMany: updateTimeEntries },
      taskParticipant: { findMany: findParticipants },
      $queryRaw: queryRaw,
    } as never;

    await updateTasksPlaceBulk(tx, [], 'pr-1', null);
    expect(updateMany).not.toHaveBeenCalled();
    await updateTasksPlaceBulk(tx, ['c1', 'c2'], 'pr-1', 'n-1');
    expect(updateMany).toHaveBeenCalled();

    await syncTimeEntriesProjectMany(tx, [], 'pr-1');
    expect(updateTimeEntries).not.toHaveBeenCalled();
    await syncTimeEntriesProjectMany(tx, ['c1', 'c2'], 'pr-1');
    expect(updateTimeEntries).toHaveBeenCalled();

    expect((await queryParticipantsByTaskIds(tx, [])).size).toBe(0);
    expect((await queryParticipantsByTaskIds(tx, ['c1'])).get('c1')).toEqual(['u1', 'u2']);
    expect(await querySubtreeProjectIds(tx, 'root')).toEqual(['pr-1', 'pr-2']);
    expect(await queryVisibleRefsAmong(tx, [], {})).toEqual([]);
    expect(await queryVisibleRefsAmong(tx, ['t1'], { deletedAt: null })).toEqual([
      { id: 't1', number: 1, title: 'Задача' },
    ]);
  });
});
