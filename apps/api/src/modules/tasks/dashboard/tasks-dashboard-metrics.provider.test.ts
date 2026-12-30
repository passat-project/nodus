import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@nodus/contracts';

import type { PrismaService } from '../../../core/database/prisma.service.js';
import type { PeriodBounds } from '../../../core/ports/dashboard-period.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import {
  computeLaborHoursKpi,
  computeTasksCompletedKpi,
  executeTasksExtendedMetric,
  resolveScopeProjectIds,
} from './tasks-dashboard-metrics.provider.js';

/** Тестовый пользователь и константа времени генерации. */
const ACTOR: AuthUser = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'user@nodus.local',
  displayName: 'Инженер',
  permissions: [],
};
const NOW = '2026-12-02T12:00:00.000Z';

/** Границы 14-дневного периода и периода `all`. */
const BOUNDS_14D: PeriodBounds = {
  from: new Date('2026-11-18T00:00:00.000Z'),
  to: new Date('2026-12-02T00:00:00.000Z'),
  prevFrom: new Date('2026-11-04T00:00:00.000Z'),
  prevTo: new Date('2026-11-18T00:00:00.000Z'),
  days: 14,
};
const BOUNDS_ALL: PeriodBounds = {
  from: null,
  to: new Date('2026-12-02T00:00:00.000Z'),
  prevFrom: null,
  prevTo: null,
  days: null,
};

/** Юнит-тесты расширенных BI-метрик задач и разрешения области видимости (#1466). */
describe('tasks-dashboard-metrics.provider (#1466)', () => {
  it('resolveScopeProjectIds разрешает company/project/portfolio и крайние случаи', async () => {
    const refsFor = vi.fn().mockResolvedValue([{ id: 'proj-1', name: 'ЖК', code: null }]);
    const visibleProjectIdsInPortfolio = vi.fn().mockResolvedValue(['proj-1', 'proj-2']);
    const reader = { refsFor, visibleProjectIdsInPortfolio } as unknown as ProjectReader;

    expect(await resolveScopeProjectIds(undefined, ACTOR, reader)).toBeNull();
    expect(await resolveScopeProjectIds({ kind: 'company' }, ACTOR, reader)).toBeNull();
    expect(await resolveScopeProjectIds({ kind: 'project', projectId: '' }, ACTOR, reader)).toEqual(
      [],
    );
    expect(refsFor).not.toHaveBeenCalled();

    expect(
      await resolveScopeProjectIds({ kind: 'project', projectId: 'proj-1' }, ACTOR, reader),
    ).toEqual(['proj-1']);
    expect(refsFor).toHaveBeenCalledWith(ACTOR, ['proj-1']);

    expect(
      await resolveScopeProjectIds({ kind: 'portfolio', portfolioId: 'port-1' }, ACTOR, reader),
    ).toEqual(['proj-1', 'proj-2']);
    expect(visibleProjectIdsInPortfolio).toHaveBeenCalledWith(ACTOR, 'port-1');

    const readerNoPortfolio = { refsFor: vi.fn() } as unknown as ProjectReader;
    expect(
      await resolveScopeProjectIds(
        { kind: 'portfolio', portfolioId: 'p' },
        ACTOR,
        readerNoPortfolio,
      ),
    ).toEqual([]);
    expect(await resolveScopeProjectIds({ kind: 'portfolio' }, ACTOR, readerNoPortfolio)).toEqual(
      [],
    );
    expect(await resolveScopeProjectIds({ kind: 'portfolio' }, ACTOR, reader)).toEqual([]);
  });

  it('computeLaborHoursKpi считает часы, дельту, фильтр userId/deptUserIds и all-период', async () => {
    const aggregate = vi
      .fn()
      .mockResolvedValueOnce({ _sum: { minutes: 90 } })
      .mockResolvedValueOnce({ _sum: { minutes: 60 } });
    const prisma = { timeEntry: { aggregate } } as unknown as PrismaService;

    const withPrev = await computeLaborHoursKpi({
      prisma,
      laborTaskWhere: { projectId: 'proj-1' },
      bounds: BOUNDS_14D,
      userId: 'u-1',
      deptUserIds: ['u-1', 'u-2'],
      generatedAt: NOW,
    });
    expect(aggregate).toHaveBeenCalledTimes(2);
    expect(withPrev.data).toEqual({
      kind: 'kpi',
      value: 90,
      valueFormat: 'duration_minutes',
      previousValue: 60,
      deltaPercent: 50,
    });

    aggregate.mockResolvedValueOnce({ _sum: { minutes: null } });
    const allRes = await computeLaborHoursKpi({
      prisma,
      laborTaskWhere: {},
      bounds: BOUNDS_ALL,
      generatedAt: NOW,
    });
    expect(aggregate).toHaveBeenCalledTimes(3);
    expect(allRes.data).toEqual({
      kind: 'kpi',
      value: 0,
      valueFormat: 'duration_minutes',
      previousValue: null,
      deltaPercent: null,
    });
  });

  it('computeTasksCompletedKpi считает завершённые задачи со сравнением и за всё время', async () => {
    const count = vi
      .fn()
      .mockResolvedValueOnce(12)
      .mockResolvedValueOnce(8)
      .mockResolvedValueOnce(25);
    const prisma = { task: { count } } as unknown as PrismaService;

    const withPrev = await computeTasksCompletedKpi({
      prisma,
      where: { projectId: 'proj-1' },
      bounds: BOUNDS_14D,
      generatedAt: NOW,
    });
    expect(withPrev.data).toEqual({ kind: 'kpi', value: 12, previousValue: 8, deltaPercent: 50 });

    const allRes = await computeTasksCompletedKpi({
      prisma,
      where: {},
      bounds: BOUNDS_ALL,
      generatedAt: NOW,
    });
    expect(allRes.data).toEqual({
      kind: 'kpi',
      value: 25,
      previousValue: null,
      deltaPercent: null,
    });
  });

  it('executeTasksExtendedMetric: tasks_plan_hours_total (вкл. null) и неизвестная метрика', async () => {
    const aggregate = vi
      .fn()
      .mockResolvedValueOnce({ _sum: { plannedMinutes: 150 } })
      .mockResolvedValueOnce({ _sum: { plannedMinutes: null } });
    const prisma = { task: { aggregate } } as unknown as PrismaService;
    const profiles = { findRefs: vi.fn() } as unknown as UserProfileReader;
    const base = {
      prisma,
      profiles,
      taskWhere: {},
      timeWhere: {},
      bounds: BOUNDS_14D,
      generatedAt: NOW,
    };

    const planRes = await executeTasksExtendedMetric({ ...base, metric: 'tasks_plan_hours_total' });
    expect(planRes?.data).toEqual({
      kind: 'kpi',
      value: 150,
      valueFormat: 'duration_minutes',
      previousValue: null,
      deltaPercent: null,
    });

    const zeroRes = await executeTasksExtendedMetric({ ...base, metric: 'tasks_plan_hours_total' });
    expect(zeroRes?.data).toEqual({
      kind: 'kpi',
      value: 0,
      valueFormat: 'duration_minutes',
      previousValue: null,
      deltaPercent: null,
    });

    expect(await executeTasksExtendedMetric({ ...base, metric: 'unknown_metric' })).toBeNull();
  });

  it('executeTasksExtendedMetric: labor_plan_vs_fact (empty, суммирование, топ-8, фолбэк имени)', async () => {
    const taskGroupBy = vi.fn().mockResolvedValueOnce([]);
    const timeGroupBy = vi.fn().mockResolvedValueOnce([]);
    const prisma = {
      task: { groupBy: taskGroupBy },
      timeEntry: { groupBy: timeGroupBy },
    } as unknown as PrismaService;
    const profiles = {
      findRefs: vi.fn().mockResolvedValue([{ id: 'u-9', displayName: 'Лидер' }]),
    } as unknown as UserProfileReader;
    const base = {
      prisma,
      profiles,
      metric: 'labor_plan_vs_fact',
      taskWhere: {},
      timeWhere: {},
      bounds: BOUNDS_14D,
      generatedAt: NOW,
    };

    expect(await executeTasksExtendedMetric(base)).toEqual({
      status: 'empty',
      generatedAt: NOW,
      data: null,
    });

    const planRows = Array.from({ length: 10 }, (_, idx) => ({
      assigneeId: `u-${idx}`,
      _sum: { plannedMinutes: idx === 9 ? 660 : (idx + 1) * 60 },
    }));
    const factRows = Array.from({ length: 10 }, (_, idx) => ({
      userId: `u-${idx}`,
      _sum: { minutes: idx === 9 ? 360 : (idx + 1) * 30 },
    }));
    taskGroupBy.mockResolvedValueOnce(planRows);
    timeGroupBy.mockResolvedValueOnce(factRows);

    const chartRes = await executeTasksExtendedMetric(base);
    expect(chartRes?.status).toBe('ok');
    if (chartRes?.data?.kind === 'chart') {
      expect(chartRes.data.valueFormat).toBe('duration_minutes');
      expect(chartRes.data.points).toHaveLength(8);
      expect(chartRes.data.categories?.[0]).toBe('Лидер');
      expect(chartRes.data.categories?.[1]).toBe('Сотрудник');
      expect(chartRes.data.series?.[0]?.values[0]).toBe(660);
      expect(chartRes.data.series?.[1]?.values[0]).toBe(360);
    }
  });

  it('executeTasksExtendedMetric: department_load_vs_norm (empty, отделы, без отдела, дефолт days=30)', async () => {
    const groupBy = vi.fn().mockResolvedValueOnce([]);
    const findMany = vi.fn();
    const prisma = { timeEntry: { groupBy }, user: { findMany } } as unknown as PrismaService;
    const profiles = { findRefs: vi.fn() } as unknown as UserProfileReader;
    const base = {
      prisma,
      profiles,
      metric: 'department_load_vs_norm',
      taskWhere: {},
      timeWhere: {},
      generatedAt: NOW,
    };

    expect(await executeTasksExtendedMetric({ ...base, bounds: BOUNDS_14D })).toEqual({
      status: 'empty',
      generatedAt: NOW,
      data: null,
    });

    groupBy.mockResolvedValueOnce([
      { userId: 'u-1', _sum: { minutes: 600 } },
      { userId: 'u-2', _sum: { minutes: 300 } },
      { userId: 'u-3', _sum: { minutes: 120 } },
    ]);
    findMany.mockResolvedValueOnce([
      { id: 'u-1', workRate: 1, department: { id: 'd-1', name: 'ГИП' } },
      { id: 'u-2', workRate: 0.5, department: { id: 'd-1', name: 'ГИП' } },
      { id: 'u-3', workRate: null, department: null },
    ]);

    const res = await executeTasksExtendedMetric({ ...base, bounds: BOUNDS_ALL });
    expect(res?.status).toBe('ok');
    if (res?.data?.kind === 'chart') {
      // При bounds.days=null берётся 30 дней -> workDays = Math.round(30*5/7) = 21.
      expect(res.data.valueFormat).toBe('duration_minutes');
      expect(res.data.categories).toEqual(['ГИП', 'Без подразделения']);
      expect(res.data.series?.[0]?.values).toEqual([900, 120]);
      expect(res.data.series?.[1]?.values).toEqual([15120, 10080]);
    }
  });
});
