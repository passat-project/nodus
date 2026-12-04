import { describe, expect, it, vi } from 'vitest';
import { Permission, type AuthUser } from '@nodus/contracts';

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

const restrictedViewer: AuthUser = {
  id: '00000000-0000-4000-8000-000000000002',
  email: 'guest@nodus.local',
  displayName: 'Подрядчик',
  permissions: [],
};

/** Фабрика BI-провайдера отсутствий с моками флага, сервиса чтения и профилей. */
function makeProvider(options?: { enabled?: boolean; items?: unknown[] }) {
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
  return { provider: new AbsencesDashboardProvider(flags, queryService, profiles), queryService };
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
});
