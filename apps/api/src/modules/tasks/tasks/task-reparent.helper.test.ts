import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, Permission, TASK_EVENTS, type AuthUser } from '@nodus/contracts';

import { lockEditTargets } from './task-lock.helper.js';
import { cascadeSubtasksPlaceMove, emitCascadeTaskPlaceMoveBatch } from './task-reparent.helper.js';
import {
  queryParticipantsByTaskIds,
  querySubtreeProjectIds,
  queryVisibleRefsAmong,
  syncTimeEntriesProjectMany,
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

const makeRepo = (children: ReturnType<typeof makeDescendant>[]) => ({
  findLiveDescendants: vi.fn(async () => children),
  lockMany: vi.fn(async () => void 0),
  updatePlaceBulk: vi.fn(async () => void 0),
  syncTimeEntriesProjectMany: vi.fn(async () => void 0),
  findParticipantsByTaskIds: vi.fn(async () => new Map<string, string[]>()),
});

describe('cascadeSubtasksPlaceMove (#1965)', () => {
  it('переносит проект, папку и time_entries всего живого поддерева одним батчем', async () => {
    const child1 = makeDescendant('c1', { projectId: 'p-old', nodeId: 'n-old' });
    const child2 = makeDescendant('c2', { projectId: 'p-old', nodeId: 'n-old' });
    const repo = makeRepo([child1, child2]);
    repo.findParticipantsByTaskIds.mockResolvedValue(new Map([['c1', ['carol']]]));
    const scope = { assertChange: vi.fn(async () => void 0) };
    const projects = {
      visibilityOf: vi.fn(async () => 'open'),
      projectTaskRights: vi.fn(async () => ({ supervisor: false })),
      assertProjectAttachable: vi.fn(async () => void 0),
    };
    const assertMembers = vi.fn(async () => void 0);
    const emitMovedBatch = vi.fn(async () => void 0);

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
        emitMovedBatch,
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
    expect(repo.syncTimeEntriesProjectMany).toHaveBeenCalledWith(TX, ['c1', 'c2'], 'p-new');
    expect(emitMovedBatch).toHaveBeenCalledWith(TX, [
      {
        taskId: 'c1',
        prevProjectId: 'p-old',
        nextProjectId: 'p-new',
        prevNodeId: 'n-old',
        nextNodeId: 'n-new',
      },
      {
        taskId: 'c2',
        prevProjectId: 'p-old',
        nextProjectId: 'p-new',
        prevNodeId: 'n-old',
        nextNodeId: 'n-new',
      },
    ]);
  });

  it('отклоняет перенос при невидимом потомке в архивном секретном проекте с нейтральным 403 (без оракула проекта)', async () => {
    const child1 = makeDescendant('c1', {
      projectId: 'p-secret-arch',
      creatorId: 'other',
      assigneeId: 'other',
    });
    const repo = makeRepo([child1]);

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
          projects: { visibilityOf: vi.fn(async () => 'secret') } as never,
          catalog: { stagesByIds: vi.fn(async () => []) } as never,
          lockedProjects: new Map([
            ['p-secret-arch', { visibility: 'secret', status: 'archived' }],
          ]),
          isProjectManagementFor: vi.fn(async () => false),
          assertMembers: vi.fn(),
          visibleIds: vi.fn(async () => []),
          emitMovedBatch: vi.fn(),
        },
      ),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    expect(repo.updatePlaceBulk).not.toHaveBeenCalled();
  });

  it('отклоняет перенос при незаблокированном проекте потомка (409 CONFLICT, защита от TOCTOU)', async () => {
    const repo = makeRepo([makeDescendant('c1', { projectId: 'p-unseen' })]);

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
          lockedProjects: new Map([['p-new', { visibility: 'open', status: 'active' }]]),
          isProjectManagementFor: vi.fn(async () => false),
          assertMembers: vi.fn(),
          visibleIds: vi.fn(async (ids) => [...ids]),
          emitMovedBatch: vi.fn(),
        },
      ),
    ).rejects.toMatchObject({ code: ErrorCode.CONFLICT });
  });

  it('отклоняет перенос, если у потомка поле project закрыто на стадии (422 STAGE_FIELD_READ_ONLY)', async () => {
    const repo = makeRepo([makeDescendant('c1')]);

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
          emitMovedBatch: vi.fn(),
        },
      ),
    ).rejects.toMatchObject({ code: ErrorCode.STAGE_FIELD_READ_ONLY });
    expect(repo.updatePlaceBulk).not.toHaveBeenCalled();
  });

  it('emitCascadeTaskPlaceMoveBatch читает потомков и состав секретного проекта один раз на каскад', async () => {
    const eventBus = { emit: vi.fn(async () => void 0) };
    const repo = {
      findManyWithParticipants: vi.fn(async () => [
        {
          id: 'c1',
          number: 42,
          projectId: 'p-secret',
          parentId: 'root',
          systemState: 'active',
          creatorId: 'alice',
          assigneeId: 'bob',
          participants: [],
        },
      ]),
    };
    const projects = {
      visibilityOf: vi.fn(async () => 'secret'),
      usersWithRoles: vi.fn(async () => ['alice']),
    };

    await emitCascadeTaskPlaceMoveBatch(
      repo as never,
      eventBus as never,
      TX,
      ACTOR,
      'p-secret',
      [
        {
          taskId: 'c1',
          prevProjectId: 'p-old',
          nextProjectId: 'p-secret',
          prevNodeId: 'n-old',
          nextNodeId: 'n-new',
        },
      ],
      projects as never,
    );

    expect(repo.findManyWithParticipants).toHaveBeenCalledTimes(1);
    expect(projects.visibilityOf).toHaveBeenCalledTimes(1);
    expect(projects.usersWithRoles).toHaveBeenCalledTimes(1);
    expect(eventBus.emit).toHaveBeenCalledWith(
      TX,
      TASK_EVENTS.UPDATED,
      expect.objectContaining({
        taskId: 'c1',
        fields: ['projectId', 'nodeId'],
        projectId: 'p-secret',
        previousProjectId: 'p-old',
        nodeId: 'n-new',
        previousNodeId: 'n-old',
      }),
      { actorId: 'alice', aggregateType: 'task', aggregateId: 'c1' },
    );
  });
});

describe('lockEditTargets и tasks-tree.queries (#1965)', () => {
  it('lockEditTargets блокирует проекты, структуру, дерево и одним lockMany задачу, родителей и потомков', async () => {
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
      { projectId: 'pr-1', parentId: 'p-old' },
      { parentId: 'p-new', nodeId: 'n-1' },
      lockProjects,
      ['pr-2'],
    );
    expect(lockProjects).toHaveBeenCalledWith(projects, TX, ['pr-1', undefined, 'pr-2']);
    expect(projects.lockNodeStructure).toHaveBeenCalledWith(TX, 'pr-1');
    expect(repo.lockTree).toHaveBeenCalledWith(TX);
    expect(repo.lockMany).toHaveBeenCalledWith(TX, ['t-1', 'p-new', 'p-old', 'c-1', 'c-2']);
  });

  it('updateTasksPlaceBulk, syncTimeEntriesProjectMany, queryParticipantsByTaskIds, querySubtreeProjectIds и queryVisibleRefsAmong', async () => {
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
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['c1', 'c2'] } },
      data: { projectId: 'pr-1', nodeId: 'n-1' },
    });

    await syncTimeEntriesProjectMany(tx, [], 'pr-1');
    expect(updateTimeEntries).not.toHaveBeenCalled();
    await syncTimeEntriesProjectMany(tx, ['c1', 'c2'], 'pr-1');
    expect(updateTimeEntries).toHaveBeenCalledWith({
      where: { taskId: { in: ['c1', 'c2'] } },
      data: { projectId: 'pr-1' },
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
