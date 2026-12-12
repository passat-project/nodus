import { Readable } from 'node:stream';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, type DashboardDocumentV2 } from '@nodus/contracts';

import type { SignedUrlService } from '../crypto/signed-url.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import type { TransactionClient } from '../database/transaction-runner.js';
import {
  assertDashboardMediaInput,
  buildSignedDashboardMediaUrls,
  cloneReportFileBindings,
  DASHBOARD_MEDIA_MAX_BYTES,
  extractDashboardMediaFileIds,
  pruneOrphanedReportFiles,
  sanitizeDashboardImage,
} from './dashboard-media.helper.js';

const FILE_1 = '11111111-1111-4111-8111-111111111111';
const FILE_2 = '22222222-2222-4222-8222-222222222222';
const FILE_FOREIGN = '33333333-3333-4333-8333-333333333333';

function docWithMedia(fileIds: string[]): DashboardDocumentV2 {
  return {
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
            title: 'Галерея',
            displayMode: 'grid',
            fit: 'cover',
            autoPlaySeconds: 0,
            items: fileIds.map((fileId, idx) => ({
              id: `item-${idx}`,
              source: 'file',
              fileId,
              cacheBustDaily: false,
            })),
            layout: { x: 0, y: 0, w: 6, h: 4 },
          },
        ],
      },
    ],
  };
}

describe('dashboard-media.helper (#1466)', () => {
  it('отклоняет запрещённый MIME (SVG) и превышение лимита размера', () => {
    expect(() => assertDashboardMediaInput('image/svg+xml', 1024)).toThrow(
      expect.objectContaining({ code: ErrorCode.REPORT_MEDIA_INVALID_TYPE }),
    );
    expect(() => assertDashboardMediaInput('image/png', DASHBOARD_MEDIA_MAX_BYTES + 1)).toThrow(
      expect.objectContaining({ code: ErrorCode.REPORT_MEDIA_TOO_LARGE, httpStatus: 413 }),
    );
  });

  it('sanitizeDashboardImage пропускает валидный PNG, перекодирует без EXIF и режет поддельный SVG с MIME image/png', async () => {
    const validPng = await sharp({
      create: { width: 4, height: 4, channels: 4, background: { r: 20, g: 80, b: 200, alpha: 1 } },
    })
      .png()
      .toBuffer();

    const clean = await sanitizeDashboardImage(Readable.from(validPng), {
      mime: 'image/png',
      size: validPng.length,
    });
    expect(clean.mime).toBe('image/png');
    expect(clean.size).toBeGreaterThan(0);

    // Злоумышленник шлёт SVG/HTML, маскируя Content-Type под image/png — sharp обязан отклонить.
    const fakeSvg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    );
    await expect(
      sanitizeDashboardImage(Readable.from(fakeSvg), { mime: 'image/png', size: fakeSvg.length }),
    ).rejects.toMatchObject({ code: ErrorCode.REPORT_MEDIA_INVALID_TYPE });

    // Пустой поток — тоже 400.
    await expect(
      sanitizeDashboardImage(Readable.from(Buffer.alloc(0)), { mime: 'image/png', size: 1 }),
    ).rejects.toMatchObject({ code: ErrorCode.REPORT_MEDIA_INVALID_TYPE });
  });

  it('extractDashboardMediaFileIds извлекает уникальные fileId из документа v2', () => {
    const ids = extractDashboardMediaFileIds(docWithMedia([FILE_1, FILE_1, FILE_2]));
    expect([...ids].sort()).toEqual([FILE_1, FILE_2]);
  });

  it('buildSignedDashboardMediaUrls подписывает ТОЛЬКО привязанные к документу fileId (защита от IDOR)', async () => {
    const prisma = {
      reportFile: {
        findMany: vi.fn().mockResolvedValue([{ fileId: FILE_1 }]),
      },
    } as unknown as Pick<PrismaService, 'reportFile'>;
    const signedUrls = {
      fileContentUrl: vi.fn((id: string) => `/api/v1/files/${id}/content?exp=1&sig=ok`),
    } as unknown as SignedUrlService;

    const urls = await buildSignedDashboardMediaUrls(
      prisma,
      signedUrls,
      'report',
      'rep-1',
      docWithMedia([FILE_1, FILE_FOREIGN]),
    );
    expect(urls).toEqual({ [FILE_1]: `/api/v1/files/${FILE_1}/content?exp=1&sig=ok` });
    expect(urls?.[FILE_FOREIGN]).toBeUndefined();
  });

  it('pruneOrphanedReportFiles учитывает grace window и ref-count при клонировании', async () => {
    const findMany = vi
      .fn()
      .mockResolvedValueOnce([{ fileId: FILE_1 }, { fileId: FILE_2 }])
      // FILE_2 всё ещё используется в другом скопированном отчёте → не удалять из FILE_STORAGE.
      .mockResolvedValueOnce([{ fileId: FILE_2 }]);
    const deleteMany = vi.fn().mockResolvedValue({ count: 2 });
    const tx = { reportFile: { findMany, deleteMany } } as unknown as TransactionClient;

    const toRemove = await pruneOrphanedReportFiles(tx, 'report', 'rep-1', new Set(), 60_000);
    expect(toRemove).toEqual([FILE_1]);
    expect(findMany.mock.calls[0]?.[0]?.where).toHaveProperty('createdAt');
    expect(deleteMany).toHaveBeenCalledWith({
      where: { ownerScope: 'report', ownerId: 'rep-1', fileId: { in: [FILE_1, FILE_2] } },
    });

    // С graceWindowMs = 0 (полное удаление отчёта) ограничение `createdAt` не ставится.
    findMany.mockReset().mockResolvedValueOnce([]);
    await pruneOrphanedReportFiles(tx, 'report', 'rep-1', new Set(), 0);
    expect(findMany.mock.calls[0]?.[0]?.where).not.toHaveProperty('createdAt');
  });

  it('cloneReportFileBindings копирует привязки со skipDuplicates', async () => {
    const createMany = vi.fn().mockResolvedValue({ count: 1 });
    const tx = {
      reportFile: {
        findMany: vi.fn().mockResolvedValue([{ fileId: FILE_1 }]),
        createMany,
      },
    } as unknown as TransactionClient;
    await cloneReportFileBindings(tx, 'home', 'default', 'rep-new', 'user-1');
    expect(createMany).toHaveBeenCalledWith({
      data: [{ ownerScope: 'report', ownerId: 'rep-new', fileId: FILE_1, uploadedById: 'user-1' }],
      skipDuplicates: true,
    });
  });
});
