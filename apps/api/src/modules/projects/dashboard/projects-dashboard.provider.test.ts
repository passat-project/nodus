import { describe, expect, it, vi } from 'vitest';
import { Permission, type AuthUser } from '@nodus/contracts';

import type { PrismaService } from '../../../core/database/prisma.service.js';
import type { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import type { ProjectsRepository } from '../projects.repository.js';
import { ProjectsDashboardProvider } from './projects-dashboard.provider.js';

const regularUser: AuthUser = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'user@nodus.local',
  displayName: 'Сотрудник',
  permissions: [],
};

const secretViewer: AuthUser = {
  id: '00000000-0000-4000-8000-000000000002',
  email: 'boss@nodus.local',
  displayName: 'Директор',
  permissions: [Permission.PROJECT_VIEW_SECRET],
};

/** Фабрика BI-провайдера проектов с моками Prisma, флагов и репозитория участия. */
function makeProvider(options?: {
  enabled?: boolean;
  participantIds?: string[];
  count?: ReturnType<typeof vi.fn>;
  groupBy?: ReturnType<typeof vi.fn>;
  types?: unknown[];
  groups?: unknown[];
}) {
  const prisma = {
    project: {
      count: options?.count ?? vi.fn().mockResolvedValue(0),
      groupBy: options?.groupBy ?? vi.fn().mockResolvedValue([]),
    },
    projectType: {
      findMany: vi.fn().mockResolvedValue(options?.types ?? []),
    },
    projectGroup: {
      findMany: vi.fn().mockResolvedValue(options?.groups ?? []),
    },
  } as unknown as PrismaService;
  const flags = {
    isEnabled: vi.fn().mockResolvedValue(options?.enabled ?? true),
  } as unknown as FeatureFlagService;
  const projectsRepo = {
    participantProjectIds: vi.fn().mockResolvedValue(options?.participantIds ?? []),
  } as unknown as ProjectsRepository;
  return {
    provider: new ProjectsDashboardProvider(prisma, flags, projectsRepo),
    prisma,
    projectsRepo,
  };
}

/** Юнит-тесты BI-провайдера `projects` (#1201): 2 актёра (обычный vs `project.view_secret`), KPI, статусы/типы/портфели. */
describe('ProjectsDashboardProvider (#1201)', () => {
  it('возвращает module_disabled при выключенном флаге projects', async () => {
    const { provider } = makeProvider({ enabled: false });
    const res = await provider.execute(
      { kind: 'kpi', source: 'projects', metric: 'projects_total', period: '30d' },
      regularUser,
    );
    expect(res.status).toBe('module_disabled');
  });

  it('обычный пользователь без участия в секретных видит только visibility=open, а с project.view_secret — без ограничения', async () => {
    const count = vi.fn().mockResolvedValueOnce(12).mockResolvedValueOnce(15);
    const { provider, projectsRepo } = makeProvider({ count, participantIds: [] });

    const r1 = await provider.execute(
      { kind: 'kpi', source: 'projects', metric: 'projects_total', period: '30d' },
      regularUser,
    );
    const r2 = await provider.execute(
      { kind: 'kpi', source: 'projects', metric: 'projects_total', period: '30d' },
      secretViewer,
    );

    expect(r1.data).toMatchObject({ kind: 'kpi', value: 12 });
    expect(r2.data).toMatchObject({ kind: 'kpi', value: 15 });
    expect(projectsRepo.participantProjectIds).toHaveBeenCalledTimes(1);
    expect(count).toHaveBeenNthCalledWith(1, { where: { visibility: 'open' } });
    expect(count).toHaveBeenNthCalledWith(2, { where: {} });
  });

  it('считает projects_active и projects_completed с дельтой к прошлому периоду', async () => {
    const count = vi
      .fn()
      .mockResolvedValueOnce(8)
      .mockResolvedValueOnce(6)
      .mockResolvedValueOnce(4);
    const { provider } = makeProvider({ count, participantIds: ['p-secret-mine'] });

    const active = await provider.execute(
      { kind: 'kpi', source: 'projects', metric: 'projects_active', period: '30d' },
      regularUser,
    );
    const completed = await provider.execute(
      { kind: 'kpi', source: 'projects', metric: 'projects_completed', period: '30d' },
      regularUser,
    );

    expect(active.data).toMatchObject({ kind: 'kpi', value: 8 });
    expect(completed.data).toMatchObject({
      kind: 'kpi',
      value: 6,
      previousValue: 4,
      deltaPercent: 50,
    });
  });

  it('строит графики по статусам, типам и рейтинг по портфелям', async () => {
    const groupBy = vi
      .fn()
      .mockResolvedValueOnce([
        { status: 'active', _count: { _all: 10 } },
        { status: 'completed', _count: { _all: 4 } },
      ])
      .mockResolvedValueOnce([
        { typeId: 't-1', _count: { _all: 9 } },
        { typeId: null, _count: { _all: 2 } },
      ])
      .mockResolvedValueOnce([{ portfolioId: 'g-1', _count: { _all: 7 } }]);

    const { provider } = makeProvider({
      groupBy,
      types: [{ id: 't-1', name: 'Жилые комплексы' }],
      groups: [{ id: 'g-1', name: 'Минск-Север' }],
    });

    const byStatus = await provider.execute(
      { kind: 'chart', source: 'projects', metric: 'projects_by_status', period: '30d' },
      secretViewer,
    );
    const byType = await provider.execute(
      { kind: 'chart', source: 'projects', metric: 'projects_by_type', period: '30d' },
      secretViewer,
    );
    const byPortfolio = await provider.execute(
      {
        kind: 'leaderboard',
        source: 'projects',
        metric: 'projects_by_portfolio',
        period: '30d',
        limit: 5,
      },
      secretViewer,
    );

    expect(byStatus.data).toMatchObject({ kind: 'chart', total: 14 });
    expect(byType.data).toMatchObject({
      kind: 'chart',
      total: 11,
      points: [
        { key: 't-1', label: 'Жилые комплексы', value: 9 },
        { key: 'no-type', label: 'Без типа', value: 2 },
      ],
    });
    expect(byPortfolio.data).toMatchObject({
      kind: 'leaderboard',
      rows: [{ id: 'g-1', label: 'Минск-Север', value: 7, linkTo: '/projects' }],
    });
  });
});
