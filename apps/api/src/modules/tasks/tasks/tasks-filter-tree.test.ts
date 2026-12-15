import { describe, expect, it, vi } from 'vitest';
import { BUILTIN_TASK_RECENT_14D_TREE, type AuthUser, type ListTasksQuery } from '@nodus/contracts';

import { TasksExtService } from './tasks-ext.service.js';

const U_ME = '00000000-0000-4000-8000-000000000001';
const STAGE_1 = '00000000-0000-4000-8000-000000000101';
const VIEW_1 = '00000000-0000-4000-8000-000000000201';
const DEPT_1 = '00000000-0000-4000-8000-000000000301';

const user = { id: U_ME, permissions: [] } as unknown as AuthUser;

describe('TasksExtService filterTree/viewId и дефолтная сортировка канбана (I-F6, #1319)', () => {
  function makeSvc() {
    const repo = {
      feedFiltersSql: vi.fn(() => []),
      page: vi.fn(async () => ({ ids: [], sortValues: [], decided: new Map() })),
      groups: vi.fn(async () => null),
      totals: vi.fn(async () => null),
      hydrateRows: vi.fn(async () => []),
    };
    const viewers = {
      resolve: vi.fn(async () => ({
        id: U_ME,
        permissions: [],
        subordinateIds: [],
        visibleProjectIds: [],
        hiddenProjectIds: [],
        deciderTaskIds: [],
      })),
    };
    const mapper = { toListItems: vi.fn(async () => []) };
    const customFields = { definitions: vi.fn(async () => []) };
    const catalog = { liveStageFlags: vi.fn(async () => []) };
    const formulas = { forRecords: vi.fn(async () => new Map()) };
    const savedViews = {
      resolveFilterTree: vi.fn(async () => BUILTIN_TASK_RECENT_14D_TREE),
    };
    const actorResolver = {
      resolveTokens: vi.fn(async () => ({
        userIdsByToken: new Map([[`dept:${DEPT_1}:1`, [U_ME]]]),
        deptIdsByToken: new Map([[`dept:${DEPT_1}:1`, [DEPT_1]]]),
      })),
    };
    const svc = new TasksExtService(
      repo as never,
      viewers as never,
      mapper as never,
      customFields as never,
      catalog as never,
      formulas as never,
      undefined,
      savedViews as never,
      actorResolver as never,
    );
    return { svc, repo, savedViews, actorResolver };
  }

  it('сохраняет дефолтную сортировку: activity для канбана раздела, stage для канбана проекта, number DESC для списка', async () => {
    const { svc, repo } = makeSvc();

    await svc.list(user, {
      scope: 'mine',
      mode: 'all_mine',
      view: 'kanban',
      limit: 50,
      stageIds: [STAGE_1],
      filterTree: BUILTIN_TASK_RECENT_14D_TREE,
    } as ListTasksQuery);
    expect(repo.page).toHaveBeenLastCalledWith(
      expect.anything(),
      [],
      undefined,
      50,
      expect.anything(),
      'activity',
    );

    await svc.list(user, {
      scope: 'mine',
      view: 'kanban',
      limit: 50,
      stageIds: [STAGE_1],
      filterTree: BUILTIN_TASK_RECENT_14D_TREE,
    } as ListTasksQuery);
    expect(repo.page).toHaveBeenLastCalledWith(
      expect.anything(),
      [],
      undefined,
      50,
      expect.anything(),
      'stage',
    );

    await svc.list(user, {
      scope: 'mine',
      view: 'list',
      limit: 50,
      filterTree: BUILTIN_TASK_RECENT_14D_TREE,
    } as ListTasksQuery);
    expect(repo.page).toHaveBeenLastCalledWith(
      expect.anything(),
      [{ field: 'number', dir: 'desc' }],
      undefined,
      50,
      expect.anything(),
      undefined,
    );
  });

  it('резолвит viewId + ActorToken через SAVED_VIEW_READER и FILTER_ACTOR_RESOLVER', async () => {
    const { svc, savedViews, actorResolver } = makeSvc();
    await svc.list(user, {
      scope: 'mine',
      view: 'list',
      limit: 50,
      viewId: VIEW_1,
      filterTree: {
        kind: 'group',
        logic: 'and',
        items: [
          {
            kind: 'rule',
            field: 'assignee',
            op: 'in',
            value: [{ kind: 'department', id: DEPT_1, includeSubdepartments: true }],
          },
        ],
      },
    } as ListTasksQuery);
    expect(savedViews.resolveFilterTree).toHaveBeenCalledWith(VIEW_1, 'task', user, {});
    expect(actorResolver.resolveTokens).toHaveBeenCalledTimes(1);
  });
});
