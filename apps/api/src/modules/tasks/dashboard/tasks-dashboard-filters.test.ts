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

    expect(matched.userId).toEqual({ in: ['u1'] });
    expect(mismatched.userId).toEqual({ in: [] });
  });

  it('resolveWeekBounds строит ровно 7-дневное окно по дате начала недели в поясе компании', () => {
    const bounds = resolveWeekBounds('2026-11-23');
    expect(bounds.days).toBe(7);
    expect(bounds.from?.toISOString()).toBe('2026-11-22T21:00:00.000Z');
    expect(bounds.to.toISOString()).toBe('2026-11-29T20:59:59.999Z');
    expect(bounds.prevFrom).toBeNull();
  });

  it('TasksDashboardProvider.visibleWhere включает архивные видимые типы задач (публичные и по роли) и отсекает чужие закрытые (W3-29)', async () => {
    const ROLE_OK = '00000000-0000-4000-8000-000000000091';
    const ROLE_OTHER = '00000000-0000-4000-8000-000000000092';
    const actor: AuthUser = {
      id: '00000000-0000-4000-8000-000000000001',
      email: 'user@nodus.local',
      displayName: 'Инженер',
      permissions: [],
    };
    const taskCount = vi.fn().mockResolvedValue(5);
    const processTypeFindMany = vi.fn().mockResolvedValue([
      { id: 'type-arch-pub', name: 'Архивный публичный', config: {}, creatable: false },
      {
        id: 'type-arch-role-ok',
        name: 'Архивный мой',
        config: { access: { view: [ROLE_OK], create: null } },
        creatable: false,
      },
      {
        id: 'type-arch-hidden',
        name: 'Архивный чужой',
        config: { access: { view: [ROLE_OTHER], create: null } },
        creatable: false,
      },
    ]);
    const provider = new TasksDashboardProvider(
      { task: { count: taskCount }, processType: { findMany: processTypeFindMany } } as never,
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
      } as never,
      { findRefs: vi.fn() } as never,
      { refsFor: vi.fn() } as never,
      { effectiveRoles: vi.fn().mockResolvedValue([{ id: ROLE_OK, code: null }]) } as never,
    );

    await provider.execute(
      { kind: 'kpi', source: 'tasks', metric: 'tasks_total', period: '30d' },
      actor,
    );

    const serialized = JSON.stringify(taskCount.mock.calls[0]?.[0]);
    expect(serialized).toContain('type-open');
    expect(serialized).toContain('type-arch-pub');
    expect(serialized).toContain('type-arch-role-ok');
    expect(serialized).not.toContain('type-arch-hidden');
  });
});
