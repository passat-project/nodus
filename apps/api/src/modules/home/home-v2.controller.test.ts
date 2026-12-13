import { Readable } from 'node:stream';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import {
  ErrorCode,
  HOME_EVENTS,
  Permission,
  type AuthUser,
  type DashboardDocumentV2,
  type DrilldownQueryBody,
} from '@nodus/contracts';

import type { SignedUrlService } from '../../core/crypto/signed-url.service.js';
import type { DashboardExportXlsxService } from '../../core/dashboard/dashboard-export-xlsx.service.js';
import { DASHBOARD_MEDIA_MAX_FILES_PER_DOC } from '../../core/dashboard/dashboard-media.helper.js';
import type { DashboardQueryEngineService } from '../../core/dashboard/dashboard-query-engine.service.js';
import type { TransactionRunner } from '../../core/database/transaction-runner.js';
import type { EventBus } from '../../core/events/event-bus.js';
import type { FileStorage } from '../../core/ports/file-storage.port.js';
import type { HomeDashboardRepository } from './home-dashboard.repository.js';
import { HomeDashboardService } from './home-dashboard.service.js';

const ADMIN: AuthUser = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'admin@nodus.local',
  displayName: 'Админ',
  permissions: [Permission.HOME_MANAGE],
};
const FILE_1 = '11111111-1111-4111-8111-111111111111';
const FILE_FOREIGN = '22222222-2222-4222-8222-222222222222';

/** Документ v2 с медиа-виджетом для проверки `toResponse` и `mediaUrls`. */
const MEDIA_DOC: DashboardDocumentV2 = {
  schemaVersion: 2,
  layoutSettings: { widthMode: 'standard' },
  defaults: { period: '30d' },
  globalFilters: [],
  pages: [
    {
      id: 'main',
      title: 'Основная',
      widgets: [
        {
          id: 'w-media',
          kind: 'media',
          title: 'Баннер',
          displayMode: 'grid',
          fit: 'cover',
          autoPlaySeconds: 0,
          items: [
            { id: 'i1', source: 'file', fileId: FILE_1 },
            { id: 'i2', source: 'file', fileId: FILE_FOREIGN },
          ],
          layout: { x: 0, y: 0, w: 6, h: 4 },
        },
      ],
    },
  ],
};

/** Создаёт стенд `HomeDashboardService` с управляемыми моками порта и БД. */
function makeServiceHarness(opts?: {
  reportFileCount?: number;
  withStorage?: boolean;
  withExporter?: boolean;
}) {
  const tx = {
    reportFile: {
      count: vi.fn().mockResolvedValue(opts?.reportFileCount ?? 0),
      create: vi.fn().mockResolvedValue({ id: 'rf-1' }),
      findMany: vi
        .fn()
        .mockResolvedValueOnce([{ fileId: 'orphan-1' }])
        .mockResolvedValueOnce([]),
      deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const repo = {
    findByScope: vi.fn().mockResolvedValue(null),
    lockRow: vi.fn().mockResolvedValue(null),
    lockHomeMedia: vi.fn().mockResolvedValue(undefined),
    findBoundMediaFileIds: vi.fn().mockResolvedValue([FILE_1]),
    create: vi.fn().mockImplementation(async (d) => ({
      id: 'd-new',
      revision: 1,
      updatedAt: new Date('2026-12-02T10:00:00Z'),
      ...d,
    })),
    update: vi.fn().mockImplementation(async (id, d) => ({
      id,
      scope: 'home',
      scopeId: 'default',
      updatedAt: new Date('2026-12-02T10:00:00Z'),
      ...d,
    })),
  };
  const txRunner = { run: vi.fn((fn: (t: unknown) => Promise<unknown>) => fn(tx)) };
  const eventBus = { emit: vi.fn().mockResolvedValue(undefined) };
  const engine = {
    getSources: vi.fn(),
    getBuilderSchema: vi.fn().mockResolvedValue({ entities: [] }),
    invalidateWidgetCache: vi.fn(),
    queryWidget: vi.fn(),
    drillDownWidget: vi.fn().mockResolvedValue({ items: [], total: 0 }),
  };
  const storage =
    opts?.withStorage === false
      ? undefined
      : {
          save: vi.fn().mockResolvedValue({ fileId: FILE_1 }),
          remove: vi.fn().mockResolvedValue(undefined),
        };
  const signedUrls =
    opts?.withStorage === false
      ? undefined
      : { fileContentUrl: vi.fn((id: string) => `/api/v1/files/${id}/content?sig=ok`) };
  const exporter =
    opts?.withExporter === false
      ? undefined
      : { buildWorkbook: vi.fn().mockResolvedValue(Buffer.from('xlsx-home')) };

  const service = new HomeDashboardService(
    repo as unknown as HomeDashboardRepository,
    txRunner as unknown as TransactionRunner,
    eventBus as unknown as EventBus,
    engine as unknown as DashboardQueryEngineService,
    exporter as unknown as DashboardExportXlsxService,
    signedUrls as unknown as SignedUrlService,
    storage as unknown as FileStorage,
  );
  return { service, repo, tx, eventBus, engine, storage, exporter };
}

/** Создаёт 2x2 PNG-буфер через `sharp` для тестов загрузки медиа. */
function makeTinyPng(): Promise<Buffer> {
  return sharp({
    create: { width: 2, height: 2, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 1 } },
  })
    .png()
    .toBuffer();
}

/** Юнит-тесты v2-методов `HomeDashboardService` и `HomeController` (#1466). */
describe('Home v2 dashboard & controller (#1466)', () => {
  it('uploadHomeMedia: отклоняет без storage, сохраняет валидный PNG через sharp и лочит медиа', async () => {
    const noStorage = makeServiceHarness({ withStorage: false });
    await expect(
      noStorage.service.uploadHomeMedia(
        ADMIN,
        { name: 'a.png', mime: 'image/png', size: 10 },
        Readable.from(Buffer.from('x')),
      ),
    ).rejects.toMatchObject({ code: ErrorCode.INTERNAL_ERROR });

    const png = await makeTinyPng();
    const { service, repo, tx, storage } = makeServiceHarness({ reportFileCount: 1 });
    const uploaded = await service.uploadHomeMedia(
      ADMIN,
      { name: 'hero.png', mime: 'image/png', size: png.length },
      Readable.from(png),
    );
    expect(uploaded).toEqual({
      fileId: FILE_1,
      url: `/api/v1/files/${FILE_1}/content?sig=ok`,
      name: 'hero.png',
      mime: 'image/png',
      size: expect.any(Number),
    });
    expect(repo.lockHomeMedia).toHaveBeenCalledWith('default', tx);
    expect(repo.lockRow).toHaveBeenCalledWith('home', 'default', tx);
    expect(storage?.save).toHaveBeenCalledTimes(1);
    expect(tx.reportFile.create).toHaveBeenCalledTimes(1);
  });

  it('uploadHomeMedia: при достижении лимита файлов бросает REPORT_MEDIA_LIMIT и откатывает файл', async () => {
    const png = await makeTinyPng();
    const { service, storage } = makeServiceHarness({
      reportFileCount: DASHBOARD_MEDIA_MAX_FILES_PER_DOC,
    });
    await expect(
      service.uploadHomeMedia(
        ADMIN,
        { name: 'limit.png', mime: 'image/png', size: png.length },
        Readable.from(png),
      ),
    ).rejects.toMatchObject({ code: ErrorCode.REPORT_MEDIA_LIMIT });
    expect(storage?.remove).toHaveBeenCalledWith([FILE_1]);
  });

  it('resetHomeDashboard создаёт новую или обновляет строку, чистит сирот и эмитит событие', async () => {
    const created = makeServiceHarness();
    const resNew = await created.service.resetHomeDashboard(ADMIN);
    expect(resNew.revision).toBe(1);
    expect(resNew.isDefault).toBe(true);
    expect(created.repo.create).toHaveBeenCalledTimes(1);
    expect(created.storage?.remove).toHaveBeenCalledWith(['orphan-1']);
    expect(created.eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      HOME_EVENTS.DASHBOARD_UPDATED,
      { scope: 'home', scopeId: 'default', revision: 1 },
      expect.objectContaining({ actorId: ADMIN.id }),
    );

    const existing = makeServiceHarness();
    existing.repo.lockRow.mockResolvedValueOnce({ id: 'd-1', revision: 2 });
    const resUpd = await existing.service.resetHomeDashboard(ADMIN);
    expect(resUpd.revision).toBe(3);
    expect(existing.repo.update).toHaveBeenCalledTimes(1);
  });

  it('exportHomeXlsx, drillDownWidget, getBuilderSchema и toResponse с mediaUrls', async () => {
    const noExporter = makeServiceHarness({ withExporter: false });
    await expect(noExporter.service.exportHomeXlsx({ period: '30d' }, ADMIN)).rejects.toMatchObject(
      { code: ErrorCode.INTERNAL_ERROR },
    );

    const { service, repo, exporter, engine } = makeServiceHarness();
    repo.findByScope.mockResolvedValueOnce({
      id: 'd-1',
      scope: 'home',
      scopeId: 'default',
      schemaVersion: 2,
      revision: 5,
      document: MEDIA_DOC,
      updatedBy: ADMIN.id,
      updatedAt: new Date('2026-12-02T12:00:00Z'),
    });
    const dash = await service.getHomeDashboard();
    expect(dash.mediaUrls).toEqual({ [FILE_1]: `/api/v1/files/${FILE_1}/content?sig=ok` });
    expect(dash.isDefault).toBe(false);

    repo.findByScope.mockResolvedValueOnce({
      id: 'd-1',
      scope: 'home',
      scopeId: 'default',
      schemaVersion: 1,
      revision: 2,
      document: { invalid: true },
      updatedBy: ADMIN.id,
      updatedAt: new Date('2026-12-02T12:00:00Z'),
    });
    expect((await service.getHomeDashboard()).isDefault).toBe(true);

    const buf = await service.exportHomeXlsx({ period: '30d', widgetId: 'w1' }, ADMIN);
    expect(buf.toString()).toBe('xlsx-home');
    expect(exporter?.buildWorkbook).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Главная страница Nodus',
        widgetId: 'w1',
        scopeContext: { kind: 'company' },
      }),
    );

    const drillBody: DrilldownQueryBody = {
      query: { kind: 'kpi', source: 'tasks', metric: 'tasks_active', period: '30d' },
      limit: 10,
    };
    await service.drillDownWidget(drillBody, ADMIN);
    await service.getBuilderSchema(ADMIN);
    expect(engine.drillDownWidget).toHaveBeenCalledWith(drillBody, ADMIN);
    expect(engine.getBuilderSchema).toHaveBeenCalledWith(ADMIN);
  });
});
