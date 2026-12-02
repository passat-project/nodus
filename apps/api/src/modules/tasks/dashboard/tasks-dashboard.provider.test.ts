import { describe, expect, it, vi } from 'vitest';
import { Permission, type AuthUser } from '@nodus/contracts';

import type { PrismaService } from '../../../core/database/prisma.service.js';
import type { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import type { ProcessCatalogReader } from '../../workflows/ports/process-catalog-reader.port.js';
import type { ViewerResolver } from '../access/task-visibility.js';
import { TasksDashboardProvider } from './tasks-dashboard.provider.js';

const regularUser: AuthUser = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'user@nodus.local',
  displayName: 'Инженер',
  permissions: [],
};

const workflowAdmin: AuthUser = {
  id: '00000000-0000-4000-8000-000000000002',
  email: 'admin@nodus.local',
  displayName: 'Админ процессов',
  permissions: [Permission.WORKFLOW_MANAGE, Permission.TASK_VIEW_ALL],
};

/** Фабрика BI-провайдера задач с моками всех портов и Prisma. */
function makeProvider(options?: {
  enabled?: boolean;
  taskCount?: ReturnType<typeof vi.fn>;
  taskGroupBy?: ReturnType<typeof vi.fn>;
  taskFindMany?: ReturnType<typeof vi.fn>;
  timeAggregate?: ReturnType<typeof vi.fn>;
  timeFindMany?: ReturnType<typeof vi.fn>;
  timeGroupBy?: ReturnType<typeof vi.fn>;
  workRates?: Map<string, number>;
}) {
  const prisma = {
    task: {
      count: options?.taskCount ?? vi.fn().mockResolvedValue(0),
      groupBy: options?.taskGroupBy ?? vi.fn().mockResolvedValue([]),
      findMany: options?.taskFindMany ?? vi.fn().mockResolvedValue([]),
    },
    timeEntry: {
      aggregate: options?.timeAggregate ?? vi.fn().mockResolvedValue({ _sum: { minutes: 0 } }),
      findMany: options?.timeFindMany ?? vi.fn().mockResolvedValue([]),
      groupBy: options?.timeGroupBy ?? vi.fn().mockResolvedValue([]),
    },
  } as unknown as PrismaService;
  const flags = {
    isEnabled: vi.fn().mockResolvedValue(options?.enabled ?? true),
  } as unknown as FeatureFlagService;
  const viewerResolver = {
    resolve: vi.fn(async (actor: AuthUser) => ({
      id: actor.id,
      permissions: actor.permissions,
      subordinateIds: [],
      visibleProjectIds: [],
      hiddenProjectIds: [],
    })),
  } as unknown as ViewerResolver;
  const catalog = {
    stagesCatalog: vi
      .fn()
      .mockResolvedValue([
        { typeId: 'type-open', typeName: 'Поручение', stageId: 's1', stageName: 'В работе' },
      ]),
  } as unknown as ProcessCatalogReader;
  const profiles = {
    findRefs: vi.fn().mockResolvedValue([
      { id: 'u1', displayName: 'Иван Петров', avatarUrl: null },
      { id: 'u2', displayName: 'Ольга Смирнова', avatarUrl: null },
    ]),
    findWorkRates: vi.fn().mockResolvedValue(options?.workRates ?? new Map([['u2', 0.5]])),
  } as unknown as UserProfileReader;
  const projectReader = {
    refsFor: vi.fn().mockResolvedValue([{ id: 'p1', name: 'ЖК Северный', code: 'П-01' }]),
  } as unknown as ProjectReader;

  return {
    provider: new TasksDashboardProvider(
      prisma,
      flags,
      viewerResolver,
      catalog,
      profiles,
      projectReader,
    ),
    prisma,
  };
}

/** Юнит-тесты BI-провайдера `tasks` (#1201): 2 актёра, закрытые типы, ручные/таймерные часы, переработки `8ч×workRate`, топ проектов. */
describe('TasksDashboardProvider (#1201)', () => {
  it('возвращает module_disabled при выключенном флаге tasks', async () => {
    const { provider } = makeProvider({ enabled: false });
    const res = await provider.execute(
      { kind: 'kpi', source: 'tasks', metric: 'tasks_active', period: '30d' },
      regularUser,
    );
    expect(res.status).toBe('module_disabled');
  });

  it('добавляет фильтр видимых типов задач для обычного сотрудника и пропускает его для workflow.manage (В2/I8)', async () => {
    const taskCount = vi.fn().mockResolvedValueOnce(12).mockResolvedValueOnce(30);
    const { provider } = makeProvider({ taskCount });

    await provider.execute(
      { kind: 'kpi', source: 'tasks', metric: 'tasks_total', period: '30d' },
      regularUser,
    );
    await provider.execute(
      { kind: 'kpi', source: 'tasks', metric: 'tasks_total', period: '30d' },
      workflowAdmin,
    );

    expect(JSON.stringify(taskCount.mock.calls[0]?.[0])).toContain('"typeId":{"in":["type-open"]}');
    expect(JSON.stringify(taskCount.mock.calls[1]?.[0])).not.toContain('"typeId"');
  });

  it('считает KPI задач (active, overdue, completed с дельтой) и общие трудозатраты (ручные + закрытые таймеры)', async () => {
    const taskCount = vi
      .fn()
      .mockResolvedValueOnce(40)
      .mockResolvedValueOnce(3)
      .mockResolvedValueOnce(15)
      .mockResolvedValueOnce(10);
    const timeAggregate = vi
      .fn()
      .mockResolvedValueOnce({ _sum: { minutes: 600 } })
      .mockResolvedValueOnce({ _sum: { minutes: 300 } });
    const { provider } = makeProvider({ taskCount, timeAggregate });

    const active = await provider.execute(
      { kind: 'kpi', source: 'tasks', metric: 'tasks_active', period: '30d' },
      workflowAdmin,
    );
    const overdue = await provider.execute(
      { kind: 'kpi', source: 'tasks', metric: 'tasks_overdue', period: '30d' },
      workflowAdmin,
    );
    const completed = await provider.execute(
      { kind: 'kpi', source: 'tasks', metric: 'tasks_completed', period: '30d' },
      workflowAdmin,
    );
    const hours = await provider.execute(
      { kind: 'kpi', source: 'tasks', metric: 'labor_hours_total', period: '30d' },
      workflowAdmin,
    );

    expect(active.data).toMatchObject({ kind: 'kpi', value: 40 });
    expect(overdue.data).toMatchObject({ kind: 'kpi', value: 3 });
    expect(completed.data).toMatchObject({
      kind: 'kpi',
      value: 15,
      previousValue: 10,
      deltaPercent: 50,
    });
    expect(hours.data).toMatchObject({
      kind: 'kpi',
      value: 10,
      unit: 'ч',
      previousValue: 5,
      deltaPercent: 100,
    });
    // Закрытые трудозатраты включают и ручные (method='manual'), и остановленные таймеры (endedAt!=null).
    expect(JSON.stringify(timeAggregate.mock.calls[0]?.[0])).toContain('"method":"manual"');
  });

  it('считает переработки сверх 8ч × workRate (с дефолтом 1.0 для null), тренд и списание по сотрудникам', async () => {
    const day = new Date('2026-11-25T00:00:00.000Z');
    const timeFindMany = vi.fn().mockResolvedValue([
      // u1 (ставка по умолчанию 1.0 → норма 480 мин): 600 мин → +2 ч переработки
      { userId: 'u1', projectId: 'p1', minutes: 360, date: day },
      { userId: 'u1', projectId: 'p1', minutes: 240, date: day },
      // u2 (ставка 0.5 → норма 240 мин): 360 мин → +2 ч переработки
      { userId: 'u2', projectId: 'p1', minutes: 360, date: day },
    ]);
    const { provider } = makeProvider({ timeFindMany, workRates: new Map([['u2', 0.5]]) });

    const overtime = await provider.execute(
      { kind: 'leaderboard', source: 'tasks', metric: 'overtime_by_user', period: '30d', limit: 5 },
      workflowAdmin,
    );
    const laborByUser = await provider.execute(
      { kind: 'chart', source: 'tasks', metric: 'labor_by_user', period: '30d' },
      workflowAdmin,
    );
    const trend = await provider.execute(
      { kind: 'chart', source: 'tasks', metric: 'labor_hours_trend', period: '30d' },
      workflowAdmin,
    );

    expect(overtime.status).toBe('ok');
    expect(overtime.data).toMatchObject({
      kind: 'leaderboard',
      unit: 'ч',
      rows: [
        { id: 'u1', value: 2 },
        { id: 'u2', value: 2 },
      ],
    });
    expect(laborByUser.data).toMatchObject({ kind: 'chart', unit: 'ч', total: 16 });
    expect(trend.data).toMatchObject({ kind: 'chart', unit: 'ч', total: 16 });
  });

  it('строит топ проектов по задачам/часам и графики статусов/приоритетов/типов/динамики', async () => {
    const taskGroupBy = vi
      .fn()
      .mockResolvedValueOnce([{ projectId: 'p1', _count: { _all: 14 } }])
      .mockResolvedValueOnce([{ systemState: 'active', _count: { _all: 22 } }])
      .mockResolvedValueOnce([{ priority: 'high', _count: { _all: 7 } }])
      .mockResolvedValueOnce([{ typeId: 'type-open', _count: { _all: 11 } }]);
    const timeGroupBy = vi.fn().mockResolvedValue([{ projectId: 'p1', _sum: { minutes: 450 } }]);
    const taskFindMany = vi
      .fn()
      .mockResolvedValue([{ completedAt: new Date('2026-11-26T12:00:00Z') }]);
    const { provider } = makeProvider({ taskGroupBy, timeGroupBy, taskFindMany });

    const topTasks = await provider.execute(
      {
        kind: 'leaderboard',
        source: 'tasks',
        metric: 'projects_top_tasks',
        period: '30d',
        limit: 5,
      },
      workflowAdmin,
    );
    const topHours = await provider.execute(
      { kind: 'chart', source: 'tasks', metric: 'projects_top_hours', period: '30d' },
      workflowAdmin,
    );
    const byStatus = await provider.execute(
      { kind: 'chart', source: 'tasks', metric: 'tasks_by_status', period: '30d' },
      workflowAdmin,
    );
    const byPriority = await provider.execute(
      { kind: 'chart', source: 'tasks', metric: 'tasks_by_priority', period: '30d' },
      workflowAdmin,
    );
    const byType = await provider.execute(
      { kind: 'leaderboard', source: 'tasks', metric: 'tasks_by_type', period: '30d', limit: 5 },
      workflowAdmin,
    );
    const trend = await provider.execute(
      { kind: 'chart', source: 'tasks', metric: 'tasks_completed_trend', period: '30d' },
      workflowAdmin,
    );

    expect(topTasks.data).toMatchObject({
      kind: 'leaderboard',
      rows: [{ id: 'p1', label: 'ЖК Северный', value: 14, linkTo: '/projects?project=p1' }],
    });
    expect(topHours.data).toMatchObject({
      kind: 'chart',
      unit: 'ч',
      points: [{ key: 'p1', label: 'ЖК Северный', value: 7.5 }],
    });
    expect(byStatus.data).toMatchObject({ kind: 'chart', total: 22 });
    expect(byPriority.data).toMatchObject({ kind: 'chart', total: 7 });
    expect(byType.data).toMatchObject({
      kind: 'leaderboard',
      rows: [{ id: 'type-open', label: 'Поручение', value: 11 }],
    });
    expect(trend.data).toMatchObject({ kind: 'chart', total: 1 });
  });
});
