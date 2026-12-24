import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@nodus/contracts';

import { resolveWeekBounds } from '../../../core/ports/dashboard-period.js';
import { applyTaskCrossFilters, buildClosedTimeWhere } from './tasks-dashboard-filters.js';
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
});
