import { describe, expect, it, vi } from 'vitest';
import {
  ErrorCode,
  HOME_EVENTS,
  defaultHomeDashboardDocument,
  type AuthUser,
} from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { DashboardQueryEngineService } from '../../core/dashboard/dashboard-query-engine.service.js';
import type { TransactionRunner } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import type { EventBus } from '../../core/events/event-bus.js';
import type { DashboardSourceProvider } from '../../core/ports/dashboard-source.port.js';
import type { DashboardSourceRegistry } from '../../core/ports/dashboard-source.registry.js';
import type { HomeDashboardRepository } from './home-dashboard.repository.js';
import { HomeDashboardService } from './home-dashboard.service.js';

const actor: AuthUser = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'admin@nodus.local',
  displayName: 'Администратор',
  permissions: ['home.manage'],
};

function makeHarness(overrides?: {
  findByScope?: ReturnType<typeof vi.fn>;
  lockRow?: ReturnType<typeof vi.fn>;
  create?: ReturnType<typeof vi.fn>;
  update?: ReturnType<typeof vi.fn>;
  providers?: DashboardSourceProvider[];
}) {
  const repo = {
    findByScope: overrides?.findByScope ?? vi.fn().mockResolvedValue(null),
    lockRow: overrides?.lockRow ?? vi.fn().mockResolvedValue(null),
    create: overrides?.create ?? vi.fn(),
    update: overrides?.update ?? vi.fn(),
  } as unknown as HomeDashboardRepository;
  const txRunner = {
    run: vi.fn((fn: (tx: unknown) => Promise<unknown>) => fn({})),
  } as unknown as TransactionRunner;
  const eventBus = { emit: vi.fn().mockResolvedValue(undefined) } as unknown as EventBus;
  const providers = overrides?.providers ?? [];
  const registry = {
    all: () => providers,
    get: (kind: string) => providers.find((p) => p.dashboardSourceKind === kind) ?? null,
  } as unknown as DashboardSourceRegistry;

  const engine = new DashboardQueryEngineService(registry);

  return {
    service: new HomeDashboardService(repo, txRunner, eventBus, engine),
    repo,
    eventBus,
  };
}

/** Юнит-тесты `HomeDashboardService` (#1201): дефолт, оптимистичная блокировка, сброс, маршрутизация. */
describe('HomeDashboardService (#1201)', () => {
  it('отдаёт системный пресет с revision=0, если строка в БД ещё не создавалась', async () => {
    const { service } = makeHarness();
    const res = await service.getHomeDashboard();
    expect(res.revision).toBe(0);
    expect(res.isDefault).toBe(true);
    expect(res.document.schemaVersion).toBe(2);
    if (res.document.schemaVersion === 2) {
      expect(res.document.pages[0]?.widgets.length).toBeGreaterThan(0);
    }
  });

  it('сохраняет первую ревизию (0 → 1) и эмитит home.dashboard_updated в транзакции', async () => {
    const doc = defaultHomeDashboardDocument();
    const create = vi.fn().mockResolvedValue({
      id: 'd-1',
      scope: 'home',
      scopeId: 'default',
      schemaVersion: 1,
      revision: 1,
      document: doc,
      updatedBy: actor.id,
      updatedAt: new Date('2026-12-02T10:00:00Z'),
    });
    const { service, eventBus } = makeHarness({ create });

    const saved = await service.saveHomeDashboard({ expectedRevision: 0, document: doc }, actor);
    expect(saved.revision).toBe(1);
    expect(saved.isDefault).toBe(false);
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      HOME_EVENTS.DASHBOARD_UPDATED,
      { scope: 'home', scopeId: 'default', revision: 1 },
      expect.objectContaining({ actorId: actor.id, aggregateId: 'd-1' }),
    );
  });

  it('возвращает 409 HOME_DASHBOARD_REVISION_CONFLICT при устаревшей expectedRevision', async () => {
    const { service } = makeHarness({
      lockRow: vi.fn().mockResolvedValue({ id: 'd-1', revision: 3 }),
    });
    await expect(
      service.saveHomeDashboard(
        { expectedRevision: 2, document: defaultHomeDashboardDocument() },
        actor,
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.HOME_DASHBOARD_REVISION_CONFLICT,
      details: { currentRevision: 3 },
    });
  });

  it('переводит гонку первой вставки P2002 в 409 HOME_DASHBOARD_REVISION_CONFLICT', async () => {
    const p2002 = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
      code: 'P2002',
      clientVersion: '7.10.1',
    });
    const { service } = makeHarness({
      create: vi.fn().mockRejectedValue(p2002),
      findByScope: vi.fn().mockResolvedValue({ revision: 1 }),
    });
    await expect(
      service.saveHomeDashboard(
        { expectedRevision: 0, document: defaultHomeDashboardDocument() },
        actor,
      ),
    ).rejects.toBeInstanceOf(DomainException);
  });

  it('сбрасывает Главную к системному шаблону с инкрементом ревизии', async () => {
    const update = vi.fn().mockResolvedValue({
      id: 'd-1',
      scope: 'home',
      scopeId: 'default',
      schemaVersion: 1,
      revision: 4,
      document: defaultHomeDashboardDocument(),
      updatedBy: actor.id,
      updatedAt: new Date('2026-12-02T11:00:00Z'),
    });
    const { service, eventBus } = makeHarness({
      lockRow: vi.fn().mockResolvedValue({ id: 'd-1', revision: 3 }),
      update,
    });

    const reset = await service.resetHomeDashboard(actor);
    expect(reset.revision).toBe(4);
    expect(reset.isDefault).toBe(true);
    expect(eventBus.emit).toHaveBeenCalled();
  });

  it('переводит гонку первой вставки P2002 при сбросе в 409 HOME_DASHBOARD_REVISION_CONFLICT', async () => {
    const p2002 = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
      code: 'P2002',
      clientVersion: '7.10.1',
    });
    const { service } = makeHarness({
      create: vi.fn().mockRejectedValue(p2002),
      findByScope: vi.fn().mockResolvedValue({ revision: 1 }),
    });
    await expect(service.resetHomeDashboard(actor)).rejects.toMatchObject({
      code: ErrorCode.HOME_DASHBOARD_REVISION_CONFLICT,
    });
  });

  it('возвращает module_disabled, если провайдер источника не зарегистрирован', async () => {
    const { service } = makeHarness({ providers: [] });
    const res = await service.queryWidget(
      { kind: 'kpi', source: 'tasks', metric: 'tasks_active', period: '30d' },
      actor,
    );
    expect(res.status).toBe('module_disabled');
    expect(res.data).toBeNull();
  });

  it('getSources возвращает только включённые источники и открытые каналы чата', async () => {
    const chatProvider: DashboardSourceProvider = {
      dashboardSourceKind: 'chat',
      isAvailable: async () => true,
      execute: async () => ({ status: 'empty', generatedAt: '', data: null }),
      listOpenChannels: async () => [
        { id: '00000000-0000-4000-8000-00000000c001', title: 'Новости', memberCount: 50 },
      ],
    };
    const disabledTasks: DashboardSourceProvider = {
      dashboardSourceKind: 'tasks',
      isAvailable: async () => false,
      execute: async () => ({ status: 'module_disabled', generatedAt: '', data: null }),
    };
    const { service } = makeHarness({ providers: [chatProvider, disabledTasks] });
    const sources = await service.getSources(actor);
    expect(sources.enabledSources).toEqual(['chat']);
    expect(sources.openChannels).toHaveLength(1);
    expect(sources.metrics.some((m) => m.source === 'tasks')).toBe(false);
  });

  it('getSources скрывает projects_top_* когда модуль projects выключен, даже если tasks включён (I10)', async () => {
    const enabledTasks: DashboardSourceProvider = {
      dashboardSourceKind: 'tasks',
      isAvailable: async () => true,
      execute: async () => ({ status: 'empty', generatedAt: '', data: null }),
    };
    const disabledProjects: DashboardSourceProvider = {
      dashboardSourceKind: 'projects',
      isAvailable: async () => false,
      execute: async () => ({ status: 'module_disabled', generatedAt: '', data: null }),
    };
    const { service } = makeHarness({ providers: [enabledTasks, disabledProjects] });
    const sources = await service.getSources(actor);
    expect(sources.metrics.some((m) => m.metric === 'tasks_active')).toBe(true);
    expect(sources.metrics.some((m) => m.metric === 'projects_top_tasks')).toBe(false);
    expect(sources.metrics.some((m) => m.metric === 'projects_top_hours')).toBe(false);
  });
});
