import { Injectable, type OnModuleInit } from '@nestjs/common';
import { DiscoveryService } from '@nestjs/core';
import { dashboardSourceKindSchema, type DashboardSourceKind } from '@nodus/contracts';

import type { DashboardSourceProvider } from './dashboard-source.port.js';

/**
 * Реестр BI-провайдеров Главной (#1201, ADR-0058): собирает провайдеры
 * модулей-владельцев через `DiscoveryService` по instance-маркеру
 * `dashboardSourceKind` (паттерн `SearchSourceRegistry`, ADR-0052).
 * Дублирование маркера — фатальная ошибка сборки графа при старте.
 */
@Injectable()
export class DashboardSourceRegistry implements OnModuleInit {
  private providers = new Map<DashboardSourceKind, DashboardSourceProvider>();

  constructor(private readonly discovery: DiscoveryService) {}

  onModuleInit(): void {
    const found = new Map<DashboardSourceKind, DashboardSourceProvider>();
    for (const wrapper of this.discovery.getProviders()) {
      const instance = wrapper.instance as unknown;
      if (!isDashboardSourceProvider(instance)) continue;
      if (found.has(instance.dashboardSourceKind)) {
        throw new Error(
          `DashboardSourceRegistry: два провайдера источника «${instance.dashboardSourceKind}» ` +
            `(${found.get(instance.dashboardSourceKind)!.constructor.name} и ${instance.constructor.name})`,
        );
      }
      found.set(instance.dashboardSourceKind, instance);
    }
    this.providers = found;
  }

  /** Провайдер источника; null — модуль не зарегистрирован. */
  get(kind: DashboardSourceKind): DashboardSourceProvider | null {
    return this.providers.get(kind) ?? null;
  }

  /** Все зарегистрированные провайдеры в детерминированном порядке схемы. */
  all(): readonly DashboardSourceProvider[] {
    return dashboardSourceKindSchema.options
      .map((kind) => this.providers.get(kind))
      .filter((provider): provider is DashboardSourceProvider => provider !== undefined);
  }
}

/** Проверка, что экземпляр провайдера Nest реализует `DashboardSourceProvider`. */
function isDashboardSourceProvider(instance: unknown): instance is DashboardSourceProvider {
  if (instance === null || typeof instance !== 'object') return false;
  const candidate = instance as {
    dashboardSourceKind?: unknown;
    isAvailable?: unknown;
    execute?: unknown;
  };
  return (
    dashboardSourceKindSchema.safeParse(candidate.dashboardSourceKind).success &&
    typeof candidate.isAvailable === 'function' &&
    typeof candidate.execute === 'function'
  );
}
