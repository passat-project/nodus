import type { DiscoveryService } from '@nestjs/core';
import { describe, expect, it } from 'vitest';

import type { DashboardSourceProvider } from './dashboard-source.port.js';
import { DashboardSourceRegistry } from './dashboard-source.registry.js';

function fakeProvider(
  kind: DashboardSourceProvider['dashboardSourceKind'],
): DashboardSourceProvider {
  return {
    dashboardSourceKind: kind,
    isAvailable: async () => true,
    execute: async () => ({ status: 'empty', generatedAt: new Date().toISOString(), data: null }),
  };
}

/** Юнит-тесты реестра BI-источников `DashboardSourceRegistry` (#1201). */
describe('DashboardSourceRegistry (#1201)', () => {
  it('собирает провайдеров по маркеру dashboardSourceKind в детерминированном порядке', () => {
    const discovery = {
      getProviders: () => [
        { instance: null },
        { instance: { foo: 'bar' } },
        { instance: fakeProvider('chat') },
        { instance: fakeProvider('tasks') },
      ],
    } as unknown as DiscoveryService;

    const registry = new DashboardSourceRegistry(discovery);
    registry.onModuleInit();

    expect(registry.get('tasks')?.dashboardSourceKind).toBe('tasks');
    expect(registry.get('projects')).toBeNull();
    expect(registry.all().map((p) => p.dashboardSourceKind)).toEqual(['tasks', 'chat']);
  });

  it('падает при старте, если два провайдера объявили один и тот же источник', () => {
    const discovery = {
      getProviders: () => [
        { instance: fakeProvider('tasks') },
        { instance: fakeProvider('tasks') },
      ],
    } as unknown as DiscoveryService;

    const registry = new DashboardSourceRegistry(discovery);
    expect(() => registry.onModuleInit()).toThrow(/два провайдера источника/);
  });
});
