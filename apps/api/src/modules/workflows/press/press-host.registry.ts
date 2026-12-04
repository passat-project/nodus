import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { DiscoveryService } from '@nestjs/core';

import type {
  WorkflowPressHost,
  WorkflowPressHosts,
} from '../../../core/ports/workflow-press-host.port.js';

/** Провайдер-хост сбора: категория — статический маркер (как `eventType` у
 *  обработчиков событий и `workflowCategory` у адаптеров движка). */
export interface WorkflowPressHostClass {
  readonly pressCategory: string;
}

/**
 * Реестр хостов сбора отметок (#463): при bootstrap обходит провайдеры
 * приложения через DiscoveryService и складывает хосты по категории.
 * Движок «Процессов» не знает модулей-владельцев: категория без хоста
 * (например, письмо до подключения #464) просто не получает раундов.
 * Две категории с одним хостом — ошибка сборки графа.
 */
@Injectable()
export class WorkflowPressHostRegistry implements WorkflowPressHosts, OnApplicationBootstrap {
  private readonly hosts = new Map<string, WorkflowPressHost>();

  constructor(private readonly discovery: DiscoveryService) {}

  onApplicationBootstrap(): void {
    for (const wrapper of this.discovery.getProviders()) {
      const instance = wrapper.instance as Partial<WorkflowPressHost> | null;
      const category = (instance?.constructor as WorkflowPressHostClass | undefined)?.pressCategory;
      if (!category || typeof instance?.lockForPress !== 'function') continue;
      if (this.hosts.has(category)) {
        throw new Error(`Workflow press host for category "${category}" is already registered`);
      }
      this.hosts.set(category, instance as WorkflowPressHost);
    }
  }

  get(category: string): WorkflowPressHost {
    const host = this.hosts.get(category);
    if (!host) throw new Error(`No workflow press host for category "${category}"`);
    return host;
  }

  has(category: string): boolean {
    return this.hosts.has(category);
  }
}
