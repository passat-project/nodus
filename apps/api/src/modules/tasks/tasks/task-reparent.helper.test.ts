import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, Permission, TASK_EVENTS, type AuthUser } from '@nodus/contracts';

import { lockEditTargets } from './task-lock.helper.js';
import { cascadeSubtasksPlaceMove, emitCascadeTaskPlaceMove } from './task-reparent.helper.js';
import {
  queryParticipantsByTaskIds,
  querySubtreeProjectIds,
  queryVisibleRefsAmong,
  updateTasksPlaceBulk,
} from './tasks-tree.queries.js';

const TX = { tx: true } as never;
const ACTOR: AuthUser = { id: 'alice', email: 'a@n.by', displayName: 'Алиса', permissions: [] };

const makeDescendant = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  typeId: 'type-1',
  projectId: 'p-old' as string | null,
  nodeId: 'n-old' as string | null,
  stageId: 'st-1',
  creatorId: 'alice',
  assigneeId: 'bob',
  confidential: false,
  fieldLocks: null,
  ...overrides,
});

describe('cascadeSubtasksPlaceMove (#1965)', () => {
  it('переносит проект, папку и time_entries всего живого поддерева единой транзакцией', async () => {
    const child1 = makeDescendant('c1', { projectId: 'p-old', nodeId: 'n-old' });
    const child2 = makeDescendant('c2', { projectId: 'p-old', nodeId: 'n-old' });
    const repo = {
      findLiveDescendants: vi.fn(async () => [child1, child2]),
      lockMany: vi.fn(async () => void 0),
      updatePlaceBulk: vi.fn(async () => void 0),
      syncTimeEntriesProject: vi.fn(async () => void 0),
      findParticipantsByTaskIds: vi.fn(async () => new Map([['c1', ['carol']]])),
    };
    const scope = { assertChange: vi.fn(async () => void 0) };
    const projects = {
      visibilityOf: vi.fn(async () => 'open'),
      projectTaskRights: vi.fn(async () => ({ supervisor: false })),
      assertProjectAttachable: vi.fn(async () => void 0),
    };
    const assertMembers = vi.fn(async () => void 0);
    const emitMoved = vi.fn(async () => void 0);

    const moved = await cascadeSubtasksPlaceMove(
      TX,
      repo as never,
      scope,
      'root',
      'p-new',
      'n-new',
      {
        actor: ACTOR,
        projects: projects as never,
        catalog: { stagesByIds: vi.fn(async () => [{ id: 'st-1', readOnlyFields: [] }]) } as never,
        lockedProjects: new Map([
          ['p-old', { visibility: 'open', status: 'active' }],
          ['p-new', { visibility: 'open', status: 'active' }],
        ]),
        isProjectManagementFor: vi.fn(async () => false),
        assertMembers,
        visibleIds: vi.fn(async (ids) => [...ids]),
        emitMoved,
      },
    );

    expect(moved).toEqual(['c1', 'c2']);
    expect(repo.lockMany).toHaveBeenCalledWith(TX, ['c1', 'c2']);
    expect(assertMembers).toHaveBeenCalledWith(
      ACTOR,
      'p-new',
      expect.arrayContaining(['alice', 'bob', 'carol']),
      TX,
    );
    expect(repo.updatePlaceBulk).toHaveBeenCalledWith(TX, ['c1', 'c2'], 'p-new', 'n-new');
    expect(repo.syncTimeEntriesProject).toHaveBeenCalledWith(TX, 'c1', 'p-new');
    expect(repo.syncTimeEntriesProject).toHaveBeenCalledWith(TX, 'c2', 'p-new');
    expect(emitMoved).toHaveBeenCalledTimes(2);
  });

  it('отклоняет перенос ветки при невидимом потомке (403 IDOR)', async () => {
    const child1 = makeDescendant('c1', { creatorId: 'other', assigneeId: 'other' });
    const repo = {
      findLiveDescendants: vi.fn(async () => [child1]),
      lockMany: vi.fn(async () => void 0),
      updatePlaceBulk: vi.fn(),
      syncTimeEntriesProject: vi.fn(),
      findParticipantsByTaskIds: vi.fn(async () => new Map()),
    };

    await expect(
      cascadeSubtasksPlaceMove(
        TX,
        repo as never,
        { assertChange: vi.fn() },
        'root',
        'p-new',
        null,
        {
          actor: ACTOR,
          projects: { visibilityOf: vi.fn(async () => 'open') } as never,
          catalog: { stagesByIds: vi.fn(async () => []) } as never,
          lockedProjects: new Map([['p-old', { visibility: 'open', status: 'active' }]]),
          isProjectManagementFor: vi.fn(async () => false),
          assertMembers: vi.fn(),
          visibleIds: vi.fn(async () => []),
          emitMoved: vi.fn(),
        },
      ),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    expect(repo.updatePlaceBulk).not.toHaveBeenCalled();
  });

  it('отклоняет перенос, если у потомка поле project закрыто на стадии (422 STAGE_FIELD_READ_ONLY)', async () => {
    const child1 = makeDescendant('c1');
    const repo = {
      findLiveDescendants: vi.fn(async () => [child1]),
      lockMany: vi.fn(async () => void 0),
      updatePlaceBulk: vi.fn(),
      syncTimeEntriesProject: vi.fn(),
      findParticipantsByTaskIds: vi.fn(async () => new Map()),
    };

    await expect(
      cascadeSubtasksPlaceMove(
        TX,
        repo as never,
        { assertChange: vi.fn() },
        'root',
        'p-new',
        null,
        {
          actor: { ...ACTOR, permissions: [Permission.TASK_MANAGE_ANY] },
          projects: { visibilityOf: vi.fn(async () => 'open') } as never,
          catalog: {
            stagesByIds: vi.fn(async () => [{ id: 'st-1', readOnlyFields: ['project'] }]),
          } as never,
          lockedProjects: new Map([['p-old', { visibility: 'open', status: 'active' }]]),
          isProjectManagementFor: vi.fn(async () => false),
          assertMembers: vi.fn(),
          visibleIds: vi.fn(async (ids) => [...ids]),
          emitMoved: vi.fn(),
        },
      ),
    ).rejects.toMatchObject({ code: ErrorCode.STAGE_FIELD_READ_ONLY });
    expect(repo.updatePlaceBulk).not.toHaveBeenCalled();
  });

  it('emitCascadeTaskPlaceMove эмитит task.updated с projectId и nodeId', async () => {
    const eventBus = { emit: vi.fn(async () => void 0) };
    const repo = {
      findWithParticipants: vi.fn(async () => ({
        id: 'c1',
        number: 42,
        projectId: 'p-new',
        parentId: 'root',
        systemState: 'active',
        creatorId: 'alice',
        assigneeId: 'bob',
        participants: [],
      })),
    };
    const projects = {
      visibilityOf: vi.fn(async () => 'open'),
      usersWithRoles: vi.fn(async () => []),
    };

    await emitCascadeTaskPlaceMove(
      repo as never,
      eventBus as never,
      TX,
      ACTOR,
      'c1',
      'p-old',
      'p-new',
      'n-old',
      'n-new',
      projects as never,
    );

    expect(eventBus.emit).toHaveBeenCalledWith(
      TX,
      TASK_EVENTS.UPDATED,
      expect.objectContaining({
        taskId: 'c1',
        fields: ['projectId', 'nodeId'],
        projectId: 'p-new',
        previousProjectId: 'p-old',
        nodeId: 'n-new',
        previousNodeId: 'n-old',
      }),
      { actorId: 'alice', aggregateType: 'task', aggregateId: 'c1' },
    );
  });
});

describe('lockEditTargets и tasks-tree.queries (#1965)', () => {
  it('lockEditTargets блокирует проекты, дерево, нового и старого родителя и отбивает закрытого/удалённого', async () => {
    const lockProjects = vi.fn(async () => new Map());
    const projects = { lockNodeStructure: vi.fn(async () => void 0) };
    const findWithParticipants = vi.fn();
    const repo = {
      lock: vi.fn(async () => void 0),
      lockMany: vi.fn(async () => void 0),
      lockTree: vi.fn(async () => void 0),
      findWithParticipants,
    };

    findWithParticipants
      .mockResolvedValueOnce({ id: 'p-new', systemState: 'active', deletedAt: null })
      .mockResolvedValueOnce({ id: 'p-old', systemState: 'closed', deletedAt: null });

    await expect(
      lockEditTargets(
        TX,
        { projects: projects as never, repo: repo as never },
        't-1',
        { projectId: 'pr-1', parentId: 'p-old' },
        { parentId: 'p-new', nodeId: 'n-1' },
        lockProjects,
        (pid) => new Error(`closed:${pid}`),
        () => new Error('missing'),
        ['pr-2'],
      ),
    ).rejects.toThrow('closed:p-old');
    expect(lockProjects).toHaveBeenCalledWith(projects, TX, ['pr-1', undefined, 'pr-2']);
    expect(projects.lockNodeStructure).toHaveBeenCalledWith(TX, 'pr-1');
    expect(repo.lockMany).toHaveBeenCalledWith(TX, ['t-1', 'p-new', 'p-old']);

    findWithParticipants.mockResolvedValueOnce(null);
    await expect(
      lockEditTargets(
        TX,
        { projects: projects as never, repo: repo as never },
        't-1',
        { projectId: null, parentId: null },
        { parentId: 'p-missing' },
        lockProjects,
        () => new Error('closed'),
        () => new Error('missing'),
      ),
    ).rejects.toThrow('missing');

    findWithParticipants.mockResolvedValueOnce({ id: 'p-closed', systemState: 'closed' });
    await expect(
      lockEditTargets(
        TX,
        { projects: projects as never, repo: repo as never },
        't-1',
        { projectId: null, parentId: null },
        { parentId: 'p-closed' },
        lockProjects,
        (pid) => new Error(`closed:${pid}`),
        () => new Error('missing'),
      ),
    ).rejects.toThrow('closed:p-closed');
  });

  it('updateTasksPlaceBulk, queryParticipantsByTaskIds, querySubtreeProjectIds и queryVisibleRefsAmong работают с пустыми и непустыми входами', async () => {
    const updateMany = vi.fn(async () => ({ count: 2 }));
    const findParticipants = vi.fn(async () => [
      { taskId: 'c1', userId: 'u1' },
      { taskId: 'c1', userId: 'u2' },
    ]);
    const findTasks = vi.fn(async () => [{ id: 't1', number: 1, title: 'Задача' }]);
    const queryRaw = vi.fn(async () => [{ project_id: 'pr-1' }, { project_id: 'pr-2' }]);
    const tx = {
      task: { updateMany, findMany: findTasks },
      taskParticipant: { findMany: findParticipants },
      $queryRaw: queryRaw,
    } as never;

    await updateTasksPlaceBulk(tx, [], 'pr-1', null);
    expect(updateMany).not.toHaveBeenCalled();
    await updateTasksPlaceBulk(tx, ['c1', 'c2'], 'pr-1', 'n-1');
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['c1', 'c2'] } },
      data: { projectId: 'pr-1', nodeId: 'n-1' },
    });

    expect((await queryParticipantsByTaskIds(tx, [])).size).toBe(0);
    expect((await queryParticipantsByTaskIds(tx, ['c1'])).get('c1')).toEqual(['u1', 'u2']);

    expect(await querySubtreeProjectIds(tx, 'root')).toEqual(['pr-1', 'pr-2']);

    expect(await queryVisibleRefsAmong(tx, [], {})).toEqual([]);
    expect(await queryVisibleRefsAmong(tx, ['t1'], { deletedAt: null })).toEqual([
      { id: 't1', number: 1, title: 'Задача' },
    ]);
  });
});
