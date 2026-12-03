import { describe, expect, it, vi } from 'vitest';
import { Permission, defaultHomeDashboardDocument, type AuthUser } from '@nodus/contracts';

import { PERMISSIONS_KEY } from '../../core/decorators/require-permissions.decorator.js';
import type { HomeDashboardService } from './home-dashboard.service.js';
import type { HomeService } from './home.service.js';
import { HomeController } from './home.controller.js';

const admin: AuthUser = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'admin@nodus.local',
  displayName: 'Администратор',
  permissions: [Permission.HOME_MANAGE],
};

/** Юнит-тесты `HomeController` (#1201): проброс методов и строгие RBAC-метаданные `home.manage`. */
describe('HomeController (#1201)', () => {
  it('пробрасывает все эндпоинты в HomeService и HomeDashboardService', async () => {
    const home = { getSummary: vi.fn().mockResolvedValue({ birthdays: [], stats: {}, labor: {} }) };
    const dashboard = {
      getHomeDashboard: vi.fn().mockResolvedValue({ revision: 0 }),
      saveHomeDashboard: vi.fn().mockResolvedValue({ revision: 1 }),
      resetHomeDashboard: vi.fn().mockResolvedValue({ revision: 2 }),
      getSources: vi.fn().mockResolvedValue({ enabledSources: [], metrics: [], openChannels: [] }),
      queryWidget: vi.fn().mockResolvedValue({ status: 'ok', generatedAt: '', data: null }),
    };
    const controller = new HomeController(
      home as unknown as HomeService,
      dashboard as unknown as HomeDashboardService,
    );

    await controller.getSummary(admin);
    await controller.getDashboard(admin);
    const body = { expectedRevision: 0, document: defaultHomeDashboardDocument() };
    await controller.saveDashboard(body, admin);
    await controller.resetDashboard(admin);
    await controller.getSources(admin);
    const query = {
      kind: 'kpi' as const,
      source: 'tasks' as const,
      metric: 'tasks_active' as const,
      period: '30d' as const,
    };
    await controller.queryWidget(query, admin);

    expect(home.getSummary).toHaveBeenCalledTimes(1);
    expect(dashboard.getHomeDashboard).toHaveBeenCalledTimes(1);
    expect(dashboard.saveHomeDashboard).toHaveBeenCalledWith(body, admin);
    expect(dashboard.resetHomeDashboard).toHaveBeenCalledWith(admin);
    expect(dashboard.getSources).toHaveBeenCalledWith(admin);
    expect(dashboard.queryWidget).toHaveBeenCalledWith(query, admin);
  });

  it('требует Permission.HOME_MANAGE на сохранении и сбросе Главной', () => {
    const savePerms = Reflect.getMetadata(PERMISSIONS_KEY, HomeController.prototype.saveDashboard);
    const resetPerms = Reflect.getMetadata(
      PERMISSIONS_KEY,
      HomeController.prototype.resetDashboard,
    );
    expect(savePerms).toEqual([Permission.HOME_MANAGE]);
    expect(resetPerms).toEqual([Permission.HOME_MANAGE]);
  });
});
