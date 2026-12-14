import type { AuthUser, ListTasksQuery } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { TasksExtRepository } from './tasks-ext.repository.js';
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
