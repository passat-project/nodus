import { describe, expect, it, vi } from 'vitest';
import { FILE_EVENTS, type DashboardDocument } from '@nodus/contracts';

import { cloneReportFileBindings } from '../../core/dashboard/dashboard-media.helper.js';
import type { PrismaService } from '../../core/database/prisma.service.js';
import { ReportFilesPurgedHandler } from './events/report-files-purged.handler.js';
import { HomeMediaMaintenanceRepository } from './home-media-maintenance.repository.js';
import { HomeMediaOrphanSweeperJob } from './home-media-orphan-sweeper.job.js';

const FILE_KEEP = '11111111-1111-4111-8111-111111111111';
const FILE_ORPHAN = '22222222-2222-4222-8222-222222222222';
const FILE_SHARED = '33333333-3333-4333-8333-333333333333';

function docWith(fileId: string): DashboardDocument {
  return {
    schemaVersion: 2,
    layoutSettings: { widthMode: 'standard' },
    defaults: { period: '30d' },
    globalFilters: [],
    pages: [
      {
        id: 'main',
        title: 'Главная',
        widgets: [
          {
            id: 'w-1',
            kind: 'media',
            title: 'Фото',
            layout: { x: 0, y: 0, w: 6, h: 4 },
            displayMode: 'single',
            items: [{ id: 'i-1', source: 'file', fileId }],
          },
        ],
      },
    ],
  } as unknown as DashboardDocument;
}

describe('Обслуживание медиа-файлов дашбордов (W14-11)', () => {
  it('ReportFilesPurgedHandler удаляет привязки report_files по FILE_EVENTS.PURGED', async () => {
    const maintenance = { deleteByFileIds: vi.fn().mockResolvedValue(2) };
    const handler = new ReportFilesPurgedHandler(maintenance as never);

    await handler.handle({
      id: 'evt-1',
      type: FILE_EVENTS.PURGED,
      payload: { fileIds: ['f-1', 'f-2'], actorId: 'u-1', freedBytes: 1024 },
      actorId: 'u-1',
      occurredAt: new Date(),
    } as never);

    expect(maintenance.deleteByFileIds).toHaveBeenCalledWith(['f-1', 'f-2']);
  });

  it('HomeMediaMaintenanceRepository.sweepOrphans транзакционно под локом удаляет сирот старше graceWindow', async () => {
    const tx = {
      $executeRaw: vi.fn().mockResolvedValue(1),
      $queryRaw: vi.fn().mockResolvedValue([]),
      dashboard: {
        findUnique: vi.fn().mockResolvedValue({ document: docWith(FILE_KEEP) }),
      },
      reportFile: {
        deleteMany: vi.fn().mockResolvedValue({ count: 2 }),
        findMany: vi.fn().mockResolvedValue([{ fileId: FILE_SHARED }]),
      },
    };
    const prisma = {
      reportFile: {
        findMany: vi.fn().mockResolvedValue([
          { ownerScope: 'home', ownerId: 'default', fileId: FILE_KEEP },
          { ownerScope: 'home', ownerId: 'default', fileId: FILE_ORPHAN },
          { ownerScope: 'home', ownerId: 'default', fileId: FILE_SHARED },
        ]),
      },
      $transaction: vi.fn(async (cb: (client: typeof tx) => Promise<string[]>) => cb(tx)),
    } as unknown as PrismaService;

    const repo = new HomeMediaMaintenanceRepository(prisma);
    const freed = await repo.sweepOrphans(10 * 60_000);

    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(tx.dashboard.findUnique).toHaveBeenCalledTimes(1);
    expect(tx.reportFile.deleteMany).toHaveBeenCalledWith({
      where: {
        ownerScope: 'home',
        ownerId: 'default',
        fileId: { in: [FILE_ORPHAN, FILE_SHARED] },
        createdAt: { lt: expect.any(Date) },
      },
    });
    expect(freed).toEqual([FILE_ORPHAN]);
  });

  it('HomeMediaOrphanSweeperJob.runOnce удаляет освободившиеся файлы из FILE_STORAGE', async () => {
    const maintenance = { sweepOrphans: vi.fn().mockResolvedValue(['f-orphan']) };
    const storage = { remove: vi.fn().mockResolvedValue(undefined) };
    const logger = { setContext: vi.fn(), warn: vi.fn() };
    const job = new HomeMediaOrphanSweeperJob(
      maintenance as never,
      logger as never,
      storage as never,
    );

    const removed = await job.runOnce(1000);
    expect(removed).toEqual(['f-orphan']);
    expect(storage.remove).toHaveBeenCalledWith(['f-orphan']);
  });

  it('cloneReportFileBindings фильтрует привязки по allowedFileIds документа', async () => {
    const tx = {
      reportFile: {
        findMany: vi.fn().mockResolvedValue([{ fileId: 'f-in-doc' }]),
        createMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    await cloneReportFileBindings(
      tx as never,
      'home',
      'default',
      'rep-1',
      'u-1',
      new Set(['f-in-doc']),
    );

    expect(tx.reportFile.findMany).toHaveBeenCalledWith({
      where: {
        ownerScope: 'home',
        ownerId: 'default',
        fileId: { in: ['f-in-doc'] },
      },
      select: { fileId: true },
    });
    expect(tx.reportFile.createMany).toHaveBeenCalledTimes(1);

    // Пустое множество allowedFileIds — ни одного запроса в БД.
    tx.reportFile.findMany.mockClear();
    await cloneReportFileBindings(tx as never, 'home', 'default', 'rep-2', 'u-1', new Set());
    expect(tx.reportFile.findMany).not.toHaveBeenCalled();
  });
});
