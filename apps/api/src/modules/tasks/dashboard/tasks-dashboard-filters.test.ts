import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@nodus/contracts';

import { resolveWeekBounds } from '../../../core/ports/dashboard-period.js';
import {
  applyTaskCrossFilters,
  buildClosedTimeWhere,
  buildTaskPlanRlsWhere,
  needsSupervisedProjectsForBuilder,
} from './tasks-dashboard-filters.js';
import { executeTasksExtendedMetric } from './tasks-dashboard-metrics.provider.js';
import { TasksDashboardProvider } from './tasks-dashboard.provider.js';

/** Юнит-тесты кросс-фильтров задач, трудозатрат, отделов и недель (#1201, I8). */
describe('tasks-dashboard-filters (#1201)', () => {
  it('накладывает все кросс-фильтры строго через AND поверх RBAC-границы', () => {
    const rbac = { OR: [{ assigneeId: 'viewer' }] };
    const where = applyTaskCrossFilters(
      rbac,
      {
        projectId: 'p1',
        taskStatus: 'active',
        taskPriority: 'high',
        taskTypeId: 't1',
        userId: 'u1',
      },
      ['u1', 'u2'],
    );
    const json = JSON.stringify(where);
    expect(json).toContain('"assigneeId":"viewer"');
    expect(json).toContain('"projectId":"p1"');
    expect(json).toContain('"systemState":"active"');
    expect(json).toContain('"priority":"high"');
    expect(json).toContain('"typeId":"t1"');
    expect(json).toContain('"in":["u1","u2"]');
  });

  it('пересекает userId и departmentId в фильтре трудозатрат', () => {
    const from = new Date('2026-11-01T00:00:00.000Z');
    const to = new Date('2026-11-30T23:59:59.000Z');
    const matched = buildClosedTimeWhere({}, from, to, 'u1', ['u1', 'u2']);
    const mismatched = buildClosedTimeWhere({}, from, to, 'u3', ['u1', 'u2']);

    expect(JSON.stringify(matched)).toContain('"userId":{"in":["u1"]}');
    expect(JSON.stringify(mismatched)).toContain('"userId":{"in":[]}');
  });

  it('применяет 4-уровневую RLS для time_entries (обычный сотрудник, руководитель, ГИП, personalOnly, #1843)', () => {
    const from = new Date('2026-12-23T21:00:00.000Z');
    const to = new Date('2026-12-24T20:59:59.999Z');

    // 1. Обычный сотрудник (нет подчинённых и проектов руководства) видит только свои списания.
    const memberWhere = buildClosedTimeWhere({}, from, to, undefined, undefined, {
      viewer: {
        id: 'u-member',
        permissions: [],
        subordinateIds: [],
        visibleProjectIds: ['proj-open-1'],
        hiddenProjectIds: ['proj-secret-1'],
      },
      supervisedProjectIds: [],
    });
    const memberJson = JSON.stringify(memberWhere);
    expect(memberJson).toContain('"userId":{"in":["u-member"]}');
    expect(memberJson).not.toContain('proj-open-1');
    expect(memberJson).toContain('"notIn":["proj-secret-1"]');

    // 2. Руководитель отдела + ГИП проекта видит себя, подчинённых и участников своего проекта.
    const gipWhere = buildClosedTimeWhere({}, from, to, undefined, undefined, {
      viewer: {
        id: 'u-gip',
        permissions: [],
        subordinateIds: ['u-sub-1'],
        visibleProjectIds: ['proj-own', 'proj-other'],
        hiddenProjectIds: [],
      },
      supervisedProjectIds: ['proj-own'],
    });
    const gipJson = JSON.stringify(gipWhere);
    expect(gipJson).toContain('"userId":{"in":["u-gip","u-sub-1"]}');
    expect(gipJson).toContain('"projectId":{"in":["proj-own"]}');
    expect(gipJson).not.toContain('proj-other');

    // 3. Рамка personalOnly принудительно режет даже директора с task.view_all на его собственный userId.
    const directorPersonal = buildClosedTimeWhere({}, from, to, undefined, undefined, {
      viewer: {
        id: 'u-director',
        permissions: ['task.view_all'],
        subordinateIds: ['u-sub-1'],
        visibleProjectIds: ['proj-own'],
        hiddenProjectIds: [],
      },
      supervisedProjectIds: ['proj-own'],
      personalOnly: true,
    });
    expect(JSON.stringify(directorPersonal)).toContain('"userId":"u-director"');

    // 4. Fail-closed при попытке подсунуть чужой userId в личном отчёте.
    const forged = buildClosedTimeWhere({}, from, to, 'u-victim', undefined, {
      viewer: {
        id: 'u-director',
        permissions: ['task.view_all'],
        subordinateIds: [],
        visibleProjectIds: [],
        hiddenProjectIds: [],
      },
      supervisedProjectIds: [],
      personalOnly: true,
    });
    expect(forged).toEqual({ id: { in: [] } });
  });

  it('resolveWeekBounds строит ровно 7-дневное окно по дате начала недели в поясе компании', () => {
    const bounds = resolveWeekBounds('2026-11-23');
    expect(bounds.days).toBe(7);
    expect(bounds.from?.toISOString()).toBe('2026-11-22T21:00:00.000Z');
    expect(bounds.to.toISOString()).toBe('2026-11-29T20:59:59.999Z');
    expect(bounds.prevFrom).toBeNull();
  });

  it('TasksDashboardProvider.visibleWhere подтягивает архивные видимые типы задач через порт ProcessCatalogReader (W3-29, I3)', async () => {
    const actor: AuthUser = {
      id: '00000000-0000-4000-8000-000000000001',
      email: 'user@nodus.local',
      displayName: 'Инженер',
      permissions: [],
    };
    const taskCount = vi.fn().mockResolvedValue(5);
    const archivedVisibleTaskTypeIds = vi
      .fn()
      .mockResolvedValue(['type-arch-pub', 'type-arch-role-ok']);
    const typeRefs = vi.fn().mockResolvedValue([
      { id: 'type-arch-pub', name: 'Архивный публичный' },
      { id: 'type-arch-role-ok', name: 'Архивный мой' },
    ]);
    const provider = new TasksDashboardProvider(
      { task: { count: taskCount } } as never,
      { isEnabled: vi.fn(async () => true) } as never,
      {
        resolve: vi.fn(async () => ({
          id: actor.id,
          permissions: [],
          subordinateIds: [],
          visibleProjectIds: [],
          hiddenProjectIds: [],
        })),
      } as never,
      {
        stagesCatalog: vi
          .fn()
          .mockResolvedValue([{ typeId: 'type-open', typeName: 'Поручение', id: 's1' }]),
        archivedVisibleTaskTypeIds,
        typeRefs,
      } as never,
      { findRefs: vi.fn() } as never,
      { refsFor: vi.fn() } as never,
    );

    await provider.execute(
      { kind: 'kpi', source: 'tasks', metric: 'tasks_total', period: '30d' },
      actor,
    );

    expect(archivedVisibleTaskTypeIds).toHaveBeenCalledWith(actor.id);
    const serialized = JSON.stringify(taskCount.mock.calls[0]?.[0]);
    expect(serialized).toContain('type-open');
    expect(serialized).toContain('type-arch-pub');
    expect(serialized).toContain('type-arch-role-ok');
    expect(serialized).not.toContain('type-arch-hidden');
  });

  it('needsSupervisedProjectsForBuilder пропускает обычные запросы tasks и включает только time_entries / spentHours (#1843)', () => {
    expect(
      needsSupervisedProjectsForBuilder({
        kind: 'table',
        period: '30d',
        limit: 10,
        builderQuery: {
          entity: 'tasks',
          measures: [{ fn: 'count' }],
          columns: ['title', 'status'],
          where: [],
          sortBy: 'value_desc',
          limit: 10,
        },
      }),
    ).toBe(false);
    expect(
      needsSupervisedProjectsForBuilder({
        kind: 'table',
        period: '30d',
        limit: 10,
        builderQuery: {
          entity: 'tasks',
          measures: [{ fn: 'count' }],
          columns: ['title', 'spentHours'],
          where: [],
          sortBy: 'value_desc',
          limit: 10,
        },
      }),
    ).toBe(true);
    expect(
      needsSupervisedProjectsForBuilder({
        kind: 'chart',
        source: 'tasks',
        metric: 'labor_by_user',
        period: '30d',
        builderQuery: {
          entity: 'time_entries',
          groupBy: { field: 'date' },
          measures: [{ fn: 'sum', field: 'minutes' }],
          where: [],
          sortBy: 'value_desc',
          limit: 10,
        },
      }),
    ).toBe(true);
  });

  it('labor_plan_vs_fact считает факт из time_entries с 4-уровневой RLS и ограничивает план по buildTaskPlanRlsWhere (#1843)', async () => {
    const taskGroupBy = vi
      .fn()
      .mockResolvedValue([{ assigneeId: 'u-self', _sum: { plannedMinutes: 240 } }]);
    const timeGroupBy = vi.fn().mockResolvedValue([{ userId: 'u-self', _sum: { minutes: 180 } }]);
    const access = {
      viewer: {
        id: 'u-self',
        permissions: [],
        subordinateIds: [],
        visibleProjectIds: ['p-open'],
        hiddenProjectIds: [],
      },
      supervisedProjectIds: [],
      personalOnly: true,
    };
    const planWhere = buildTaskPlanRlsWhere({ deletedAt: null }, access);
    expect(JSON.stringify(planWhere)).toContain('"assigneeId":"u-self"');

    const res = await executeTasksExtendedMetric({
      prisma: { task: { groupBy: taskGroupBy }, timeEntry: { groupBy: timeGroupBy } } as never,
      profiles: {
        findRefs: vi.fn().mockResolvedValue([{ id: 'u-self', displayName: 'Сотрудник' }]),
      } as never,
      metric: 'labor_plan_vs_fact',
      taskWhere: { deletedAt: null },
      timeWhere: { userId: 'u-self' },
      timeAccess: access,
      bounds: resolveWeekBounds('2026-12-21'),
      generatedAt: '2026-12-24T10:00:00.000Z',
    });

    expect(res?.status).toBe('ok');
    expect(timeGroupBy).toHaveBeenCalledWith(
      expect.objectContaining({ by: ['userId'], where: { userId: 'u-self' } }),
    );
    expect(JSON.stringify(taskGroupBy.mock.calls[0]?.[0])).toContain('"assigneeId":"u-self"');
  });

  it('W2-03-7: applyTaskCrossFilters и buildClosedTimeWhere возвращают fail-closed для скрытого проекта (#1918)', () => {
    const secretProjectId = '11111111-1111-4111-8111-111111111111';
    const openProjectId = '22222222-2222-4222-8222-222222222222';
    const base = { deletedAt: null };

    // Фильтр по скрытому проекту (в любом регистре UUID) отсекает все задачи.
    expect(
      applyTaskCrossFilters(base, { projectId: secretProjectId.toUpperCase() }, undefined, [
        secretProjectId,
      ]),
    ).toEqual({ id: { in: [] } });

    // Фильтр по открытому проекту работает штатно.
    expect(
      applyTaskCrossFilters(base, { projectId: openProjectId }, undefined, [secretProjectId]),
    ).toEqual({ AND: [base, { projectId: openProjectId }] });

    // Без фильтра по projectId общая статистика не отсекается.
    expect(applyTaskCrossFilters(base, undefined, undefined, [secretProjectId])).toBe(base);

    // В buildClosedTimeWhere фильтр по скрытому проекту также fail-closed.
    const timeWhere = buildClosedTimeWhere(
      base,
      new Date('2026-12-01T00:00:00Z'),
      new Date('2026-12-27T00:00:00Z'),
      undefined,
      undefined,
      {
        viewer: {
          id: 'u-1',
          permissions: [],
          subordinateIds: [],
          visibleProjectIds: [openProjectId],
          hiddenProjectIds: [secretProjectId],
        },
        supervisedProjectIds: [],
      },
      { projectIdFilter: secretProjectId },
    );
    expect(timeWhere).toEqual({ id: { in: [] } });
  });
});
