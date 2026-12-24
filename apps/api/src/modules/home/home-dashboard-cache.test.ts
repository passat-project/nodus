import { describe, expect, it, vi } from 'vitest';
import { CHAT_EVENTS, FILE_EVENTS, KB_EVENTS, WORKFLOW_EVENTS } from '@nodus/contracts';

import { DashboardQueryEngineService } from '../../core/dashboard/dashboard-query-engine.service.js';
import { HomeWidgetCacheInvalidatorHandler } from './events/home-widget-cache-invalidator.handler.js';
import { HomeDashboardService } from './home-dashboard.service.js';

describe('HomeDashboardService.queryWidget кэш и singleflight (#1431)', () => {
  it('кэширует ответ виджета по actor + permissions + query и дедуплицирует параллельные вызовы', async () => {
    const execute = vi.fn(async () => ({
      status: 'ok' as const,
      generatedAt: '2026-12-11T00:00:00Z',
      data: { kind: 'kpi' as const, value: 42 },
    }));
    const registry = { get: vi.fn(() => ({ isAvailable: async () => true, execute })) };
    const engine = new DashboardQueryEngineService(registry as never);
    const svc = new HomeDashboardService({} as never, {} as never, {} as never, engine);

    const actor1 = { id: 'u1', permissions: ['task.view_all'] } as never;
    const actor2 = { id: 'u2', permissions: ['task.view_all'] } as never;
    const query = { source: 'tasks', metric: 'open_tasks', kind: 'kpi', period: '30d' } as never;

    const [r1, r2] = await Promise.all([
      svc.queryWidget(query, actor1),
      svc.queryWidget(query, actor1),
    ]);
    expect(r1).toEqual(r2);
    expect(execute).toHaveBeenCalledTimes(1);

    // Повторный вызов того же актора — из кэша.
    await svc.queryWidget(query, actor1);
    expect(execute).toHaveBeenCalledTimes(1);

    // Другой актор — свой ключ кэша, отдельный расчёт.
    await svc.queryWidget(query, actor2);
    expect(execute).toHaveBeenCalledTimes(2);

    // Другой порядок тех же прав — тот же ключ кэша.
    const actorPermOrderA = { id: 'u3', permissions: ['b', 'a'] } as never;
    const actorPermOrderB = { id: 'u3', permissions: ['a', 'b'] } as never;
    await svc.queryWidget(query, actorPermOrderA);
    await svc.queryWidget(query, actorPermOrderB);
    expect(execute).toHaveBeenCalledTimes(3);

    // Инвалидация кэша сбрасывает кэш немедленно.
    svc.invalidateWidgetCache();
    await svc.queryWidget(query, actor1);
    expect(execute).toHaveBeenCalledTimes(4);
  });

  it('HomeWidgetCacheInvalidatorHandler сбрасывает кэш по событиям KB, чата, файлов и процессов', async () => {
    const engine = { invalidateWidgetCache: vi.fn() } as unknown as DashboardQueryEngineService;
    const handler = new HomeWidgetCacheInvalidatorHandler(engine);

    const makeEvt = (type: string) => ({
      id: 'e1',
      type,
      payload: {},
      actorId: null,
      aggregateType: null,
      aggregateId: null,
      createdAt: new Date(),
    });

    await handler.handle(makeEvt(KB_EVENTS.SPACE_UPDATED));
    await handler.handle(makeEvt(CHAT_EVENTS.MESSAGE_DELETED));
    await handler.handle(makeEvt(FILE_EVENTS.PURGED));
    await handler.handle(makeEvt(WORKFLOW_EVENTS.PUBLISHED));

    expect(engine.invalidateWidgetCache).toHaveBeenCalledWith('kb');
    expect(engine.invalidateWidgetCache).toHaveBeenCalledWith('chat');
    expect(engine.invalidateWidgetCache).toHaveBeenCalledWith('files');
    expect(engine.invalidateWidgetCache).toHaveBeenCalledWith();
  });
});
