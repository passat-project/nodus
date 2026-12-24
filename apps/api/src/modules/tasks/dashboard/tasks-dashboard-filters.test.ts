import { describe, expect, it } from 'vitest';

import { resolveWeekBounds } from '../../../core/ports/dashboard-period.js';
import { applyTaskCrossFilters, buildClosedTimeWhere } from './tasks-dashboard-filters.js';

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
});
