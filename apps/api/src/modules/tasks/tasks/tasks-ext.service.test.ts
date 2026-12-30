import { ErrorCode, type AuthUser, type ListTasksQuery } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { Prisma } from '../../../generated/prisma/client.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { TasksExtRepository, taskListSqlContext } from './tasks-ext.repository.js';
import { TasksExtService } from './tasks-ext.service.js';

const USER: AuthUser = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'a@b.by',
  displayName: 'Иван',
  permissions: [],
};
const TASK_1 = '22222222-2222-4222-8222-222222222222';
const STAGE_1 = '33333333-3333-4333-8333-333333333333';

describe('TasksExtService и TasksExtRepository.feedFiltersSql (#438)', () => {
  it('feedFiltersSql добавляет фильтры stageIds и recentClosedDays', () => {
    const repo = new TasksExtRepository({} as never);
    const parts = repo.feedFiltersSql(
      {
        scope: 'mine',
        limit: 20,
        stageIds: [STAGE_1],
        recentClosedDays: 14,
      } as ListTasksQuery,
      USER.id,
      new Date('2026-12-02T12:00:00Z'),
    );
    expect(parts.length).toBeGreaterThanOrEqual(2);
    const sqlText = parts.map((p) => p.strings.join('?')).join(' ');
    expect(sqlText).toContain('stage_id');
    expect(sqlText).toContain('completed_at');
  });

  it('list обрабатывает mode=my_actions, role=decider (пустой и непустой) и includePrimaryAction', async () => {
    const repo = {
      feedFiltersSql: vi.fn().mockReturnValue([]),
      page: vi.fn().mockResolvedValue({ ids: [], sortValues: [], decided: new Set() }),
      groups: vi.fn(),
      totals: vi.fn(),
      rowsByIds: vi.fn().mockResolvedValue([]),
    };
    const viewers = {
      resolve: vi.fn().mockResolvedValue({
        id: USER.id,
        permissions: [],
        subordinateIds: [],
        visibleProjectIds: [],
        hiddenProjectIds: [],
        deciderTaskIds: [],
      }),
    };
    const primaryActions = {
      attach: vi.fn(async (_u, items) => items),
    };
    const service = new TasksExtService(
      repo as never,
      viewers as never,
      { toListItems: vi.fn().mockResolvedValue([]) } as never,
      { definitions: vi.fn().mockResolvedValue([]) } as never,
      { liveStageFlags: vi.fn().mockResolvedValue([]) } as never,
      { readStates: vi.fn().mockResolvedValue(new Map()) } as never,
      primaryActions as never,
    );

    // 1. mode=my_actions + includePrimaryAction=true
    await service.list(USER, {
      scope: 'mine',
      mode: 'my_actions',
      includePrimaryAction: true,
      limit: 20,
    } as ListTasksQuery);
    expect(primaryActions.attach).toHaveBeenCalledTimes(1);
    const firstWhere = (repo.page.mock.calls[0]?.[0] as { strings: string[] }).strings.join('?');
    expect(firstWhere).toContain('task_action_holders');

    // 2. role=decider с пустым deciderTaskIds → FALSE (не открывает чужие задачи)
    await service.list(USER, {
      scope: 'all',
      role: 'decider',
      limit: 20,
    } as ListTasksQuery);
    const secondWhere = (repo.page.mock.calls[1]?.[0] as { strings: string[] }).strings.join('?');
    expect(secondWhere).toContain('FALSE');

    // 3. role=decider с непустым deciderTaskIds → t.id IN (...)
    viewers.resolve.mockResolvedValueOnce({
      id: USER.id,
      permissions: [],
      subordinateIds: [],
      visibleProjectIds: [],
      hiddenProjectIds: [],
      deciderTaskIds: [TASK_1],
    });
    await service.list(USER, {
      scope: 'all',
      role: 'decider',
      limit: 20,
    } as ListTasksQuery);
    const thirdWhere = (repo.page.mock.calls[2]?.[0] as { strings: string[] }).strings.join('?');
    expect(thirdWhere).toContain('t.id IN');

    // 4. mode=my_overdue → 1:1 со счётчиком counters.overdue (open + deadline < now + личная ответственность).
    await service.list(USER, {
      scope: 'mine',
      mode: 'my_overdue',
      limit: 20,
    } as ListTasksQuery);
    const fourthWhere = (repo.page.mock.calls[3]?.[0] as { strings: string[] }).strings.join('?');
    expect(fourthWhere).toContain("t.system_state IN ('backlog', 'active', 'paused')");
    expect(fourthWhere).toContain('t.deadline <');
    expect(fourthWhere).toContain('t.creator_id =');
  });
});

function rawCallText(call: readonly unknown[]): string {
  const strings = call[0] as readonly string[];
  const values = call
    .slice(1)
    .map((v) =>
      v && typeof v === 'object' && 'strings' in v ? (v as Prisma.Sql).strings.join('?') : '?',
    );
  return strings.map((s, i) => s + (values[i] ?? '')).join('');
}

describe('TasksExtRepository — DECIDED_JOIN и валидация курсора activity (#1319)', () => {
  it('подключает DECIDED_JOIN в page/stageCountsSql/totals/groups/count при фильтре по d.decided_* и отклоняет битый курсор', async () => {
    const queryRaw = vi.fn().mockResolvedValue([{ count: 1 }]);
    const repo = new TasksExtRepository({ $queryRaw: queryRaw } as never);
    const ctx = taskListSqlContext(new Map());
    const whereWithDecided = Prisma.sql`d.decided_by = ANY(${[USER.id]}::uuid[])`;
    const plainWhere = Prisma.sql`t.assignee_id = ${USER.id}::uuid`;

    await repo.page(whereWithDecided, [], undefined, 20, ctx);
    await repo.stageCountsSql(whereWithDecided, new Date('2026-12-15T10:00:00.000Z'));
    await repo.totals(whereWithDecided, [], ctx);
    await repo.groups(whereWithDecided, 'stage', [], ctx);
    await repo.count(whereWithDecided);

    expect(queryRaw).toHaveBeenCalledTimes(5);
    for (const call of queryRaw.mock.calls) {
      const sqlText = rawCallText(call);
      expect(sqlText).toContain('LEFT JOIN LATERAL');
      expect(sqlText).toContain('transition_records tr');
    }

    queryRaw.mockClear();
    await repo.count(plainWhere);
    const plainSqlText = rawCallText(queryRaw.mock.calls[0]!);
    expect(plainSqlText).not.toContain('LEFT JOIN LATERAL');

    await expect(
      repo.page(plainWhere, [], { o: ['not-a-date'], id: TASK_1 }, 20, ctx, 'activity'),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof DomainException &&
        err.code === ErrorCode.VALIDATION_FAILED &&
        err.httpStatus === 400,
    );
  });

  it('list переключает раскладку при 0 строк и пересчитывает page/groups/totals на одном where (#1807)', async () => {
    const repo = {
      feedFiltersSql: vi.fn((q: ListTasksQuery) =>
        q.search ? [Prisma.sql`t.title ILIKE ${q.search}`] : [],
      ),
      page: vi.fn(),
      groups: vi.fn().mockResolvedValue([{ key: STAGE_1, count: 1, totals: [1] }]),
      totals: vi.fn().mockResolvedValue({ t0: 1 }),
      rowsByIds: vi.fn().mockResolvedValue([]),
    };
    const viewers = {
      resolve: vi.fn().mockResolvedValue({
        id: USER.id,
        permissions: [],
        subordinateIds: [],
        visibleProjectIds: [],
        hiddenProjectIds: [],
        deciderTaskIds: [],
      }),
    };
    const service = new TasksExtService(
      repo as never,
      viewers as never,
      {
        toListItems: vi.fn().mockResolvedValue([]),
        refs: vi.fn().mockResolvedValue(new Map()),
      } as never,
      { definitions: vi.fn().mockResolvedValue([]) } as never,
      { liveStageFlags: vi.fn().mockResolvedValue([]) } as never,
      { readStates: vi.fn().mockResolvedValue(new Map()) } as never,
    );

    // 1. 0 → fallback на альтернативную раскладку: page, groups, totals пересчитаны с новым where.
    repo.page
      .mockResolvedValueOnce({ ids: [], sortValues: [], decided: new Map() })
      .mockResolvedValueOnce({ ids: [TASK_1], sortValues: [[1]], decided: new Map() });
    const res = await service.list(USER, {
      scope: 'mine',
      limit: 20,
      search: 'ghbdtn',
      group: { field: 'stage' },
      totals: [{ fn: 'count' }],
    } as ListTasksQuery);
    expect(repo.page).toHaveBeenCalledTimes(2);
    expect(repo.groups).toHaveBeenCalledTimes(2);
    expect(repo.totals).toHaveBeenCalledTimes(2);
    expect(res.groups).toEqual([{ key: STAGE_1, count: 1, totals: [{ fn: 'count', value: 1 }] }]);
    expect(res.totals).toEqual([{ fn: 'count', value: 1 }]);
    const secondPageWhere = repo.page.mock.calls[1]?.[0] as Prisma.Sql;
    const secondGroupsWhere = repo.groups.mock.calls[1]?.[0] as Prisma.Sql;
    const secondTotalsWhere = repo.totals.mock.calls[1]?.[0] as Prisma.Sql;
    expect(secondPageWhere).toBe(secondGroupsWhere);
    expect(secondPageWhere).toBe(secondTotalsWhere);
    expect(secondPageWhere.values).toContain('привет');

    // 2. Успешный запрос → ровно 1 вызов без повтора.
    repo.page.mockClear();
    repo.groups.mockClear();
    repo.totals.mockClear();
    repo.page.mockResolvedValueOnce({ ids: [TASK_1], sortValues: [[1]], decided: new Map() });
    await service.list(USER, { scope: 'mine', limit: 20, search: 'привет' } as ListTasksQuery);
    expect(repo.page).toHaveBeenCalledTimes(1);

    // 3. Фильтр hasSubtasks: коррелированный EXISTS / NOT EXISTS с алиасом c (#1855).
    repo.page.mockClear();
    repo.page.mockResolvedValue({ ids: [], sortValues: [], decided: new Map() });
    await service.list(USER, { scope: 'mine', limit: 20, hasSubtasks: true } as ListTasksQuery);
    await service.list(USER, { scope: 'mine', limit: 20, hasSubtasks: false } as ListTasksQuery);
    const sqlTrue = (repo.page.mock.calls[0]?.[0] as Prisma.Sql).strings.join('?');
    const sqlFalse = (repo.page.mock.calls[1]?.[0] as Prisma.Sql).strings.join('?');
    expect(sqlTrue).toContain('EXISTS (SELECT 1 FROM tasks c WHERE c.parent_id = t.id');
    expect(sqlTrue).not.toContain('NOT EXISTS');
    expect(sqlFalse).toContain('NOT EXISTS (SELECT 1 FROM tasks c WHERE c.parent_id = t.id');
  });
});
