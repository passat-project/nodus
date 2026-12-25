import { describe, expect, it, vi } from 'vitest';
import { Permission, type AuthUser, type WidgetQueryBody } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import type { PrismaService } from '../../../core/database/prisma.service.js';
import type { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { AbsencesQueryService } from '../absences-query.service.js';
import { AbsencesDashboardProvider } from './absences-dashboard.provider.js';

const viewer: AuthUser = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'user@nodus.local',
  displayName: 'Сотрудник',
  permissions: [Permission.DIRECTORY_READ],
};

const managerViewer: AuthUser = {
  id: '00000000-0000-4000-8000-000000000003',
  email: 'hr@nodus.local',
  displayName: 'Руководитель HR',
  permissions: [Permission.DIRECTORY_READ, Permission.ABSENCE_MANAGE],
};

const restrictedViewer: AuthUser = {
  id: '00000000-0000-4000-8000-000000000002',
  email: 'guest@nodus.local',
  displayName: 'Подрядчик',
  permissions: [],
};

/** Разворачивает аргументы `$queryRaw` в плоскую пару `{ sql, values }`. */
function captureRaw(first: unknown, ...rest: unknown[]) {
  const q = Array.isArray(first)
    ? Prisma.sql(first as unknown as TemplateStringsArray, ...rest)
    : (first as Prisma.Sql);
  return { sql: q.sql, values: [...q.values] };
}

/** Создаёт мок Prisma с перехватом SQL внутри `$transaction` BI-движка. */
function makePrismaSpy(rows: unknown[] = []) {
  const queries: { sql: string; values: unknown[] }[] = [];
  const tx = {
    $executeRawUnsafe: vi.fn().mockResolvedValue(0),
    $queryRaw: vi.fn().mockImplementation((first: unknown, ...rest: unknown[]) => {
      queries.push(captureRaw(first, ...rest));
      return Promise.resolve(rows);
    }),
  };
  const prisma = {
    $transaction: vi.fn().mockImplementation((fn: (t: typeof tx) => unknown) => fn(tx)),
  } as unknown as PrismaService;
  return { prisma, queries };
}

/** Фабрика BI-провайдера отсутствий с моками флага, сервиса чтения, профилей и Prisma. */
function makeProvider(options?: { enabled?: boolean; items?: unknown[]; prisma?: PrismaService }) {
  const flags = {
    isEnabled: vi.fn().mockResolvedValue(options?.enabled ?? true),
  } as unknown as FeatureFlagService;
  const queryService = {
    current: vi.fn().mockResolvedValue({ items: options?.items ?? [] }),
  } as unknown as AbsencesQueryService;
  const profiles = {
    findRefs: vi.fn().mockResolvedValue([
      { id: 'u1', displayName: 'Иван Петров', avatarUrl: null },
      { id: 'u2', displayName: 'Мария Сидорова', avatarUrl: null },
    ]),
  } as unknown as UserProfileReader;
  return {
    provider: new AbsencesDashboardProvider(flags, queryService, profiles, options?.prisma),
    queryService,
  };
}

/** Юнит-тесты BI-провайдера `absences` (#1201): счётчик, причины, «кого нет сегодня» и выключенный флаг. */
describe('AbsencesDashboardProvider (#1201)', () => {
  it('возвращает module_disabled при отключённом флаге absences', async () => {
    const { provider } = makeProvider({ enabled: false });
    const res = await provider.execute(
      { kind: 'kpi', source: 'absences', metric: 'absences_today_count', period: '30d' },
      viewer,
    );
    expect(res.status).toBe('module_disabled');
    expect(res.data).toBeNull();
  });

  it('возвращает no_access без права directory.read и не читает отсутствия (S1A-10)', async () => {
    const { provider, queryService } = makeProvider({ items: [] });
    const res = await provider.execute(
      { kind: 'absences_today', showUpcoming: false, limit: 10 },
      restrictedViewer,
    );
    expect(res.status).toBe('no_access');
    expect(res.data).toBeNull();
    expect(queryService.current).not.toHaveBeenCalled();
  });

  it('считает только активных отсутствующих сегодня и строит распределение по причинам', async () => {
    const { provider, queryService } = makeProvider({
      items: [
        {
          userId: 'u1',
          type: 'vacation',
          startDate: '2026-12-01',
          endDate: '2026-12-10',
          state: 'active',
        },
        {
          userId: 'u2',
          type: 'business_trip',
          startDate: '2026-12-05',
          endDate: '2026-12-06',
          state: 'upcoming',
        },
      ],
    });

    const kpi = await provider.execute(
      { kind: 'kpi', source: 'absences', metric: 'absences_today_count', period: '30d' },
      viewer,
    );
    const chart = await provider.execute(
      { kind: 'chart', source: 'absences', metric: 'absences_by_type', period: '30d' },
      viewer,
    );

    expect(queryService.current).toHaveBeenCalledWith(viewer);
    expect(kpi.data).toMatchObject({ kind: 'kpi', value: 1 });
    expect(chart.data).toMatchObject({
      kind: 'chart',
      total: 1,
      points: [{ key: 'vacation', value: 1 }],
    });
  });

  it('формирует список «Кого нет сегодня» с опцией showUpcoming и сортировкой текущих первыми', async () => {
    const { provider } = makeProvider({
      items: [
        {
          userId: 'u2',
          type: 'business_trip',
          startDate: '2026-12-05',
          endDate: '2026-12-06',
          state: 'upcoming',
        },
        {
          userId: 'u1',
          type: 'vacation',
          startDate: '2026-12-01',
          endDate: '2026-12-10',
          state: 'active',
        },
      ],
    });

    const withUpcoming = await provider.execute(
      { kind: 'absences_today', showUpcoming: true, limit: 10 },
      viewer,
    );
    const onlyToday = await provider.execute(
      { kind: 'absences_today', showUpcoming: false, limit: 10 },
      viewer,
    );

    expect(withUpcoming.status).toBe('ok');
    expect(withUpcoming.data).toMatchObject({
      kind: 'absences_today',
      todayCount: 1,
      items: [
        { user: { id: 'u1' }, isCurrent: true },
        { user: { id: 'u2' }, isCurrent: false },
      ],
    });
    expect(onlyToday.data).toMatchObject({
      kind: 'absences_today',
      todayCount: 1,
      items: [{ user: { id: 'u1' }, isCurrent: true }],
    });
  });

  it('executeBuilderQuery и drillDown фильтруют confirmed и маскируют restricted-причины для обычного сотрудника', async () => {
    const { prisma, queries } = makePrismaSpy([{ g_key: 'other', g_label: 'other', m_0: 2 }]);
    const { provider } = makeProvider({ prisma });
    const query: WidgetQueryBody = {
      kind: 'chart',
      source: 'absences',
      metric: 'absences_by_type',
      period: '30d',
      builderQuery: {
        entity: 'absences',
        measures: [{ fn: 'count' }],
        groupBy: { field: 'type' },
        where: [],
        sortBy: 'value_desc',
        limit: 10,
      },
    };

    const builderRes = await provider.executeBuilderQuery(query, viewer);
    expect(builderRes.status).toBe('ok');
    expect(queries[0]?.sql).toContain(`a."status" = 'confirmed'`);
    expect(queries[0]?.sql).toContain(`THEN 'other'`);
    expect(JSON.stringify(queries[0]?.values)).toContain('absenteeism');

    queries.length = 0;
    await provider.drillDown(
      { query, dimension: 'absenceType', bucketKey: 'other', limit: 20 },
      viewer,
    );
    expect(queries).toHaveLength(1);
    expect(queries[0]?.sql).toContain('COUNT(*) OVER()');
    expect(queries[0]?.sql).toContain(`a."status" = 'confirmed'`);
    expect(queries[0]?.sql).toContain(`THEN 'other'`);
  });

  it('executeBuilderQuery и drillDown с правом ABSENCE_MANAGE не маскируют причины, а без DIRECTORY_READ блокируют', async () => {
    const { prisma, queries } = makePrismaSpy([
      { g_key: 'absenteeism', g_label: 'absenteeism', m_0: 1 },
    ]);
    const { provider } = makeProvider({ prisma });
    const query: WidgetQueryBody = {
      kind: 'chart',
      source: 'absences',
      metric: 'absences_by_type',
      period: '30d',
      builderQuery: {
        entity: 'absences',
        measures: [{ fn: 'count' }],
        groupBy: { field: 'type' },
        where: [],
        sortBy: 'value_desc',
        limit: 10,
      },
    };

    await provider.executeBuilderQuery(query, managerViewer);
    expect(queries[0]?.sql).toContain(`a."status" = 'confirmed'`);
    expect(queries[0]?.sql).not.toContain(`THEN 'other'`);

    queries.length = 0;
    await provider.drillDown(
      { query, dimension: 'absenceType', bucketKey: 'absenteeism', limit: 20 },
      managerViewer,
    );
    expect(queries[0]?.sql).toContain(`a."status" = 'confirmed'`);
    expect(queries[0]?.sql).not.toContain(`THEN 'other'`);

    const denied = await provider.executeBuilderQuery(query, restrictedViewer);
    expect(denied.status).toBe('no_access');
  });

  it('drillDown: для builderQuery передаёт период, использует a."user_id" и не дублирует фильтр absenceType (W9-11)', async () => {
    const { prisma, queries } = makePrismaSpy([{ cnt: 1, id: 'u1', title: 'Иван' }]);
    const { provider } = makeProvider({ prisma });
    const query: WidgetQueryBody = {
      kind: 'chart',
      source: 'absences',
      metric: 'absences_by_type',
      period: '30d',
      builderQuery: {
        entity: 'absences',
        measures: [{ fn: 'count' }],
        groupBy: { field: 'type' },
        where: [],
        sortBy: 'value_desc',
        limit: 10,
      },
    };

    await provider.drillDown(
      { query, dimension: 'absenceType', bucketKey: 'vacation', limit: 20 },
      managerViewer,
    );

    const sql = queries[0]?.sql ?? '';
    expect(queries).toHaveLength(1);
    expect(sql).toContain('COUNT(*) OVER()::int AS "_total"');
    expect(sql).toContain('SELECT DISTINCT ON (a."user_id")');
    expect(sql).toContain('a."start_date" >=');
    // В BI-конструкторе по отсутствиям уволенные скрываются по умолчанию (#1873).
    expect(sql).toContain(`u."status" = 'active'`);
    // bucketKey при наличии bq.groupBy не дублируется через extra.
    const vacationMatches = (queries[0]?.values ?? []).filter((v) => v === 'vacation');
    expect(vacationMatches.length).toBeLessThanOrEqual(2);
  });

  it('drillDown: для preset-виджетов Главной фильтрует активных сегодня и u."status" = active (W9-11)', async () => {
    const { prisma, queries } = makePrismaSpy([{ cnt: 1, id: 'u1', title: 'Иван' }]);
    const { provider } = makeProvider({ prisma });
    const presetQuery: WidgetQueryBody = {
      kind: 'chart',
      source: 'absences',
      metric: 'absences_by_type',
      period: '30d',
    };

    await provider.drillDown(
      { query: presetQuery, dimension: 'absenceType', bucketKey: 'vacation', limit: 20 },
      viewer,
    );

    const countSql = queries[0]?.sql ?? '';
    expect(countSql).toContain(`a."status" = 'confirmed'`);
    expect(countSql).toContain('a."start_date" <=');
    expect(countSql).toContain('a."end_date" IS NULL OR a."end_date" >=');
    expect(countSql).toContain(`u."status" = 'active'`);
    expect(countSql).toContain(`THEN 'other'`);
    expect(queries[0]?.values).toContain('vacation');
  });
});
