import { describe, expect, it, vi } from 'vitest';
import type { AuthUser, WidgetQueryResult } from '@nodus/contracts';

import type { DashboardSourceProvider } from '../ports/dashboard-source.port.js';
import type { DashboardSourceRegistry } from '../ports/dashboard-source.registry.js';
import { DashboardQueryEngineService } from './dashboard-query-engine.service.js';

const ACTOR: AuthUser = {
  id: '22222222-2222-4222-8222-222222222222',
  email: 'u@nodus.local',
  displayName: 'Иван',
  permissions: [],
};

describe('DashboardQueryEngineService частичная инвалидация inFlight (#471 W2)', () => {
  it('invalidateWidgetCache(sourceKind) инкрементирует per-source эпоху: устаревший inFlight не отравляет кэш и не вымывает другие домены', async () => {
    let resolveStale!: (v: WidgetQueryResult) => void;
    const stalePromise = new Promise<WidgetQueryResult>((resolve) => {
      resolveStale = resolve;
    });
    const freshResult: WidgetQueryResult = {
      status: 'ok',
      generatedAt: '2026-12-14T10:01:00Z',
      data: {
        kind: 'calendar_today',
        pendingInvitesCount: 0,
        activeResourceBookingsCount: 0,
        items: [],
      },
    };
    const staleResult: WidgetQueryResult = {
      status: 'ok',
      generatedAt: '2026-12-14T10:00:00Z',
      data: {
        kind: 'calendar_today',
        pendingInvitesCount: 1,
        activeResourceBookingsCount: 0,
        items: [],
      },
    };
    const tasksResult: WidgetQueryResult = {
      status: 'ok',
      generatedAt: '2026-12-14T10:00:00Z',
      data: { kind: 'kpi', value: 7, previousValue: null, deltaPercent: null },
    };

    const calendarProvider: DashboardSourceProvider = {
      dashboardSourceKind: 'calendar',
      isAvailable: vi.fn().mockResolvedValue(true),
      execute: vi.fn().mockReturnValueOnce(stalePromise).mockResolvedValueOnce(freshResult),
    };
    const tasksProvider: DashboardSourceProvider = {
      dashboardSourceKind: 'tasks',
      isAvailable: vi.fn().mockResolvedValue(true),
      execute: vi.fn().mockResolvedValue(tasksResult),
    };
    const registry = {
      all: () => [calendarProvider, tasksProvider],
      get: (kind: string) =>
        kind === 'calendar' ? calendarProvider : kind === 'tasks' ? tasksProvider : undefined,
    } as unknown as DashboardSourceRegistry;

    const engine = new DashboardQueryEngineService(registry);
    const calQuery = { kind: 'calendar_today' as const };
    const taskQuery = {
      kind: 'kpi' as const,
      source: 'tasks' as const,
      metric: 'tasks_total' as const,
      period: '30d' as const,
    };

    // Прогреваем кэш задач — он не должен сброситься при инвалидации календаря.
    await engine.queryWidget(taskQuery, ACTOR);
    expect(tasksProvider.execute).toHaveBeenCalledTimes(1);

    // Запрос A уходит в полёт, затем приходит мутация календаря и стартует свежий запрос B.
    const inflightA = engine.queryWidget(calQuery, ACTOR);
    engine.invalidateWidgetCache('calendar');
    const resultB = await engine.queryWidget(calQuery, ACTOR);
    expect(resultB).toEqual(freshResult);

    // Устаревший запрос A завершается позже — не должен перезаписать свежий кэш.
    resolveStale(staleResult);
    expect(await inflightA).toEqual(staleResult);

    // Повторное чтение отдаёт свежий результат B из кэша, а кэш задач остался горячим.
    const cached = await engine.queryWidget(calQuery, ACTOR);
    expect(cached).toEqual(freshResult);
    expect(calendarProvider.execute).toHaveBeenCalledTimes(2);

    await engine.queryWidget(taskQuery, ACTOR);
    expect(tasksProvider.execute).toHaveBeenCalledTimes(1);
  });
});
