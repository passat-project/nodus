import { describe, expect, it, vi } from 'vitest';
import { Permission, type AuthUser } from '@nodus/contracts';

import type { PrismaService } from '../../../core/database/prisma.service.js';
import type { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import type { ProcessCatalogReader } from '../../workflows/ports/process-catalog-reader.port.js';
import { executeLettersDrilldown } from './correspondence-dashboard-builder.provider.js';
import { CorrespondenceDashboardProvider } from './correspondence-dashboard.provider.js';

const regularUser: AuthUser = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'user@nodus.local',
  displayName: 'Сотрудник',
  permissions: [],
};

const registrarUser: AuthUser = {
  id: '00000000-0000-4000-8000-000000000002',
  email: 'clerk@nodus.local',
  displayName: 'Делопроизводитель',
  permissions: [Permission.CORRESPONDENCE_REGISTER, Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL],
};

/** Фабрика BI-провайдера корреспонденции с моками Prisma, флагов и каталога стадий. */
function makeProvider(options?: {
  enabled?: boolean;
  count?: ReturnType<typeof vi.fn>;
  groupBy?: ReturnType<typeof vi.fn>;
  findMany?: ReturnType<typeof vi.fn>;
  stages?: { id: string; name: string }[];
  visibleProjectIds?: readonly string[];
}) {
  const prisma = {
    letter: {
      count: options?.count ?? vi.fn().mockResolvedValue(0),
      groupBy: options?.groupBy ?? vi.fn().mockResolvedValue([]),
      findMany: options?.findMany ?? vi.fn().mockResolvedValue([]),
    },
  } as unknown as PrismaService;
  const flags = {
    isEnabled: vi.fn().mockResolvedValue(options?.enabled ?? true),
  } as unknown as FeatureFlagService;
  const catalog = {
    stagesByIds: vi.fn().mockResolvedValue(options?.stages ?? []),
  } as unknown as ProcessCatalogReader;
  const profiles = {
    findIdsByDepartment: vi.fn().mockResolvedValue(['00000000-0000-4000-8000-000000000001']),
  } as unknown as UserProfileReader;
  const projectReader = {
    refsFor: vi.fn(async (_actor: AuthUser, ids: string[]) =>
      ids
        .filter((id) => options?.visibleProjectIds?.includes(id))
        .map((id) => ({ id, name: 'Проект', code: null })),
    ),
  } as unknown as ProjectReader;
  return {
    provider: new CorrespondenceDashboardProvider(prisma, flags, catalog, profiles, projectReader),
    prisma,
  };
}

/** Юнит-тесты BI-провайдера `correspondence` (#1201): 2 актёра (обычный vs регистратор/конфиденциальные), KPI, графики. */
describe('CorrespondenceDashboardProvider (#1201)', () => {
  it('возвращает module_disabled при отключённом флаге correspondence', async () => {
    const { provider } = makeProvider({ enabled: false });
    const res = await provider.execute(
      { kind: 'kpi', source: 'correspondence', metric: 'letters_incoming', period: '30d' },
      regularUser,
    );
    expect(res.status).toBe('module_disabled');
  });

  it('letters_new_queue возвращает 0 без обращения к БД для пользователя без correspondence.register (I8)', async () => {
    const count = vi.fn().mockResolvedValue(9);
    const { provider } = makeProvider({ count });

    const forRegular = await provider.execute(
      { kind: 'kpi', source: 'correspondence', metric: 'letters_new_queue', period: '30d' },
      regularUser,
    );
    const forRegistrar = await provider.execute(
      { kind: 'kpi', source: 'correspondence', metric: 'letters_new_queue', period: '30d' },
      registrarUser,
    );

    expect(forRegular.data).toMatchObject({ kind: 'kpi', value: 0 });
    expect(forRegistrar.data).toMatchObject({ kind: 'kpi', value: 9 });
    expect(count).toHaveBeenCalledTimes(1);
    expect(count).toHaveBeenCalledWith({
      where: {
        AND: [
          {
            deletedAt: null,
            direction: 'incoming',
            registeredAt: null,
            systemState: { not: 'closed' },
          },
          {},
        ],
      },
    });
  });

  it('фильтрует конфиденциальные письма для обычного сотрудника и считает дельту по входящим/исходящим', async () => {
    const count = vi
      .fn()
      .mockResolvedValueOnce(20)
      .mockResolvedValueOnce(10)
      .mockResolvedValueOnce(3);
    const { provider } = makeProvider({ count });

    const incoming = await provider.execute(
      { kind: 'kpi', source: 'correspondence', metric: 'letters_incoming', period: '30d' },
      regularUser,
    );
    const overdue = await provider.execute(
      { kind: 'kpi', source: 'correspondence', metric: 'letters_overdue', period: '30d' },
      registrarUser,
    );

    expect(incoming.data).toMatchObject({
      kind: 'kpi',
      value: 20,
      previousValue: 10,
      deltaPercent: 100,
    });
    // Для обычного сотрудника в запросе обязательно условие конфиденциальности.
    expect(JSON.stringify(count.mock.calls[0]?.[0])).toContain('"confidential":false');
    // Для пользователя с CORRESPONDENCE_VIEW_CONFIDENTIAL ограничения confidential нет.
    expect(JSON.stringify(count.mock.calls[2]?.[0])).not.toContain('"confidential":false');
    expect(overdue.data).toMatchObject({ kind: 'kpi', value: 3 });
  });

  it('строит графики по направлениям, стадиям (с UUID stageId в key, #1919) и динамике по неделям', async () => {
    const stage1 = '00000000-0000-4000-8000-000000000101';
    const stage2 = '00000000-0000-4000-8000-000000000102';
    const groupBy = vi
      .fn()
      .mockResolvedValueOnce([
        { direction: 'incoming', _count: { _all: 15 } },
        { direction: 'outgoing', _count: { _all: 9 } },
      ])
      .mockResolvedValueOnce([
        { stageId: stage1, _count: { _all: 5 } },
        { stageId: stage2, _count: { _all: 3 } },
      ]);
    const findMany = vi
      .fn()
      .mockResolvedValue([
        { registeredAt: new Date('2026-11-18T10:00:00Z') },
        { registeredAt: new Date('2026-11-19T10:00:00Z') },
        { registeredAt: new Date('2026-11-26T10:00:00Z') },
      ]);
    const { provider } = makeProvider({
      groupBy,
      findMany,
      stages: [
        { id: stage1, name: 'В работе' },
        { id: stage2, name: 'На согласовании' },
      ],
    });

    const byDir = await provider.execute(
      { kind: 'chart', source: 'correspondence', metric: 'letters_by_direction', period: '30d' },
      registrarUser,
    );
    const byStage = await provider.execute(
      { kind: 'chart', source: 'correspondence', metric: 'letters_by_stage', period: '30d' },
      registrarUser,
    );
    const trend = await provider.execute(
      { kind: 'chart', source: 'correspondence', metric: 'letters_trend', period: '30d' },
      registrarUser,
    );

    expect(byDir.data).toMatchObject({ kind: 'chart', total: 24 });
    expect(byStage.data).toMatchObject({
      kind: 'chart',
      total: 8,
      points: [
        { key: stage1, label: 'В работе', value: 5 },
        { key: stage2, label: 'На согласовании', value: 3 },
      ],
    });
    expect(trend.data).toMatchObject({ kind: 'chart', total: 3 });
    expect((trend.data as { points: unknown[] }).points).toHaveLength(2);
  });

  it('применяет кросс-фильтр filters.letterStageId к KPI корреспонденции (#1919)', async () => {
    const stageId = '00000000-0000-4000-8000-000000000101';
    const count = vi.fn().mockResolvedValue(4);
    const { provider } = makeProvider({ count });

    const res = await provider.execute(
      {
        kind: 'kpi',
        source: 'correspondence',
        metric: 'letters_incoming',
        period: '30d',
        filters: { letterStageId: stageId },
      },
      registrarUser,
    );
    expect(res.data).toMatchObject({ kind: 'kpi', value: 4 });
    expect(JSON.stringify(count.mock.calls[0]?.[0])).toContain(`"stageId":"${stageId}"`);
  });

  it('не раскрывает переписку секретного проекта через filters.projectId для постороннего (Sec-1, I8)', async () => {
    const secretProjectId = '00000000-0000-4000-8000-000000009999';
    const visibleProjectId = '00000000-0000-4000-8000-000000001111';
    const count = vi.fn().mockResolvedValue(7);
    const groupBy = vi.fn().mockResolvedValue([{ direction: 'incoming', _count: { _all: 7 } }]);
    const { provider } = makeProvider({
      count,
      groupBy,
      visibleProjectIds: [visibleProjectId],
    });

    // Посторонний фильтрует по секретному проекту -> 0 / empty без запроса в БД писем.
    const b = { source: 'correspondence' as const, period: '30d' as const };
    const flt = { projectId: secretProjectId };
    const sc = { kind: 'project' as const, projectId: secretProjectId };
    const [kpiHidden, spentHidden, spentEmptyScope, chartHidden] = await Promise.all([
      provider.execute(
        { ...b, kind: 'kpi', metric: 'letters_incoming', filters: flt },
        regularUser,
      ),
      provider.execute(
        { ...b, kind: 'kpi', metric: 'letters_spent_hours', filters: flt },
        regularUser,
      ),
      provider.execute(
        { ...b, kind: 'kpi', metric: 'letters_spent_hours', scopeContext: sc },
        regularUser,
      ),
      provider.execute(
        { ...b, kind: 'chart', metric: 'letters_by_direction', filters: flt },
        regularUser,
      ),
    ]);
    expect(kpiHidden.data).toMatchObject({ kind: 'kpi', value: 0 });
    expect([spentHidden.data, spentEmptyScope.data]).toEqual([
      expect.objectContaining({ kind: 'kpi', value: 0, valueFormat: 'duration_minutes' }),
      expect.objectContaining({ kind: 'kpi', value: 0, valueFormat: 'duration_minutes' }),
    ]);
    expect(chartHidden.status).toBe('empty');
    expect(chartHidden.data).toBeNull();
    expect(count).not.toHaveBeenCalled();
    expect(groupBy).not.toHaveBeenCalled();

    // Видимый проект проходит штатно и фильтрует письма.
    const chartVisible = await provider.execute(
      {
        kind: 'chart',
        source: 'correspondence',
        metric: 'letters_by_direction',
        period: '30d',
        filters: { projectId: visibleProjectId },
      },
      registrarUser,
    );
    expect(chartVisible.data).toMatchObject({ kind: 'chart', total: 7 });
    expect(groupBy).toHaveBeenCalledTimes(1);
  });

  it('executeLettersDrilldown: валидный UUID стадии фильтрует по stage_id, не-UUID даёт fail-closed false (#1919)', async () => {
    const queries: string[] = [];
    const tx = {
      $executeRaw: vi.fn().mockResolvedValue(0),
      $executeRawUnsafe: vi.fn().mockResolvedValue(0),
      $queryRaw: vi.fn(async (...args: unknown[]) => {
        const dump = (x: unknown): string => {
          if (Array.isArray(x)) return x.map(dump).join(' ');
          if (x && typeof x === 'object' && 'strings' in x) {
            const obj = x as { strings?: readonly string[]; values?: readonly unknown[] };
            return `${(obj.strings ?? []).join('?')} ${(obj.values ?? []).map(dump).join(' ')}`;
          }
          return String(x);
        };
        queries.push(dump(args));
        return [{ total: 0 }];
      }),
    };
    const prisma = {
      fieldDefinition: { findMany: vi.fn().mockResolvedValue([]) },
      $transaction: vi.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
    } as unknown as PrismaService;
    const validStage = '00000000-0000-4000-8000-000000000101';
    const baseQuery = {
      kind: 'chart' as const,
      source: 'correspondence' as const,
      metric: 'letters_by_stage' as const,
      period: '30d' as const,
    };

    await executeLettersDrilldown(
      prisma,
      { query: baseQuery, dimension: 'letterStageId', bucketKey: validStage, limit: 20 },
      registrarUser,
    );
    expect(queries.some((q) => q.includes('l."stage_id" ='))).toBe(true);

    queries.length = 0;
    await executeLettersDrilldown(
      prisma,
      { query: baseQuery, dimension: 'letterStageId', bucketKey: 'not-a-uuid', limit: 20 },
      registrarUser,
    );
    expect(queries.some((q) => q.includes('false'))).toBe(true);
    expect(queries.some((q) => q.includes('l."stage_id" ='))).toBe(false);
  });
});
