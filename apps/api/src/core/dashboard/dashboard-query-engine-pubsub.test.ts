import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import type { AuthUser, WidgetQueryBody, WidgetQueryResult } from '@nodus/contracts';

import {
  DASHBOARD_WIDGET_CACHE_INVALIDATE_CHANNEL,
  DashboardQueryEngineService,
} from './dashboard-query-engine.service.js';
import {
  FEATURE_FLAG_CACHE_INVALIDATE_CHANNEL,
  FeatureFlagService,
} from '../feature-flags/feature-flag.service.js';

const ACTOR: AuthUser = {
  id: 'u-1',
  email: 'a@b.c',
  displayName: 'Иван',
  permissions: [],
};

const QUERY: WidgetQueryBody = {
  kind: 'kpi',
  source: 'tasks',
  metric: 'tasks_open',
} as unknown as WidgetQueryBody;

function makeMockRedis() {
  const sub = Object.assign(new EventEmitter(), {
    status: 'ready',
    subscribe: vi.fn().mockResolvedValue(1),
    disconnect: vi.fn(),
  });
  const main = {
    status: 'ready',
    publish: vi.fn().mockResolvedValue(1),
    duplicate: vi.fn(() => sub),
  };
  return { main, sub };
}

describe('DashboardQueryEngineService & FeatureFlagService (W14-10)', () => {
  it('проверяет provider.isAvailable() ДО widgetCache и не кэширует module_disabled', async () => {
    let available = false;
    const execute = vi.fn(async (): Promise<WidgetQueryResult> => ({
      status: 'ok',
      generatedAt: '2026-12-22T00:00:00.000Z',
      data: { kind: 'kpi', value: 42 } as never,
    }));
    const provider = {
      dashboardSourceKind: 'tasks',
      isAvailable: vi.fn(async () => available),
      execute,
    };
    const registry = { get: vi.fn(() => provider), all: vi.fn(() => [provider]) };
    const engine = new DashboardQueryEngineService(registry as never);

    // 1. Модуль выключен → module_disabled, НЕ кэшируется
    const res1 = await engine.queryWidget(QUERY, ACTOR);
    expect(res1.status).toBe('module_disabled');
    expect(execute).not.toHaveBeenCalled();

    // 2. Модуль включили → сразу вычисляется и кэшируется
    available = true;
    const res2 = await engine.queryWidget(QUERY, ACTOR);
    expect(res2.status).toBe('ok');
    expect(execute).toHaveBeenCalledTimes(1);

    // 3. Повторный вызов пока модуль включён → из кэша
    const res3 = await engine.queryWidget(QUERY, ACTOR);
    expect(res3.status).toBe('ok');
    expect(execute).toHaveBeenCalledTimes(1);

    // 4. Модуль снова выключили → isAvailable() вызывается ДО кэша, немедленно module_disabled!
    available = false;
    const res4 = await engine.queryWidget(QUERY, ACTOR);
    expect(res4.status).toBe('module_disabled');
  });

  it('синхронизирует сброс кэша виджетов между репликами через Redis Pub/Sub', async () => {
    const { main, sub } = makeMockRedis();
    const execute = vi.fn(async (): Promise<WidgetQueryResult> => ({
      status: 'ok',
      generatedAt: '2026-12-22T00:00:00.000Z',
      data: { kind: 'kpi', value: 1 } as never,
    }));
    const provider = {
      dashboardSourceKind: 'tasks',
      isAvailable: vi.fn(async () => true),
      execute,
    };
    const registry = { get: vi.fn(() => provider), all: vi.fn(() => [provider]) };
    const engine = new DashboardQueryEngineService(registry as never, main as never);
    engine.onModuleInit();

    await engine.queryWidget(QUERY, ACTOR);
    expect(execute).toHaveBeenCalledTimes(1);

    // Сигнал от другой реплики сбрасывает локальный кэш
    sub.emit(
      'message',
      DASHBOARD_WIDGET_CACHE_INVALIDATE_CHANNEL,
      JSON.stringify({ senderId: 'other-replica', sourceKind: 'tasks' }),
    );
    await engine.queryWidget(QUERY, ACTOR);
    expect(execute).toHaveBeenCalledTimes(2);

    // Локальная инвалидация публикует сигнал в Redis
    engine.invalidateWidgetCache('tasks');
    expect(main.publish).toHaveBeenCalledWith(
      DASHBOARD_WIDGET_CACHE_INVALIDATE_CHANNEL,
      expect.stringContaining('"sourceKind":"tasks"'),
    );

    engine.onModuleDestroy();
    expect(sub.disconnect).toHaveBeenCalled();
  });

  it('FeatureFlagService публикует сброс в Redis Pub/Sub и сбрасывает кэш виджетов на всех репликах', async () => {
    const { main, sub } = makeMockRedis();
    const repo = {
      findEnabled: vi.fn().mockResolvedValue(true),
      findEnabledKeys: vi.fn().mockResolvedValue(['tasks']),
      setEnabled: vi.fn().mockResolvedValue(undefined),
    };
    const dashboardEngine = { invalidateWidgetCache: vi.fn() };
    const flags = new FeatureFlagService(repo as never, main as never, dashboardEngine as never);
    flags.onModuleInit();

    expect(await flags.isEnabled('tasks')).toBe(true);
    expect(repo.findEnabled).toHaveBeenCalledTimes(1);

    // Сигнал другой реплики сбрасывает и кэш флага, и локальный кэш виджетов
    repo.findEnabled.mockResolvedValue(false);
    sub.emit(
      'message',
      FEATURE_FLAG_CACHE_INVALIDATE_CHANNEL,
      JSON.stringify({ senderId: 'other-replica', key: 'tasks' }),
    );
    expect(dashboardEngine.invalidateWidgetCache).toHaveBeenCalledWith(undefined, {
      localOnly: true,
    });
    expect(await flags.isEnabled('tasks')).toBe(false);

    // setEnabled публикует в Redis и сбрасывает кэш виджетов
    await flags.setEnabled('tasks', true);
    expect(main.publish).toHaveBeenCalledWith(
      FEATURE_FLAG_CACHE_INVALIDATE_CHANNEL,
      expect.stringContaining('"key":"tasks"'),
    );

    flags.onModuleDestroy();
    expect(sub.disconnect).toHaveBeenCalled();
  });
});
