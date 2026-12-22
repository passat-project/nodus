import { describe, expect, it, vi } from 'vitest';
import type { DashboardDocument } from '@nodus/contracts';

import type { PrismaService } from '../../core/database/prisma.service.js';
import { HomeMediaFileAccessContributor } from './home-media-file-access.provider.js';

const FILE_PUBLISHED = '11111111-1111-4111-8111-111111111111';
const FILE_REMOVED = '22222222-2222-4222-8222-222222222222';
const FILE_OTHER = '33333333-3333-4333-8333-333333333333';

function makeDocWithFile(fileId: string): DashboardDocument {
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
            id: 'w-media',
            kind: 'media',
            title: 'Баннер',
            layout: { x: 0, y: 0, w: 6, h: 4 },
            displayMode: 'single',
            items: [{ id: 'item-1', source: 'file', fileId }],
          },
        ],
      },
    ],
  } as unknown as DashboardDocument;
}

/** Юнит-тесты контрибьютора медиа-файлов Главной (`owner_scope = 'home'`, #1466, W14-11). */
describe('HomeMediaFileAccessContributor (#1466, W14-11)', () => {
  it('открывает опубликованное фото Главной сотруднику и закрывает удалённое/неопубликованное', async () => {
    const prisma = {
      reportFile: {
        findFirst: vi
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({ fileId: FILE_PUBLISHED, uploadedById: 'u-editor' })
          .mockResolvedValueOnce({ fileId: FILE_REMOVED, uploadedById: 'u-editor' })
          .mockResolvedValueOnce({ fileId: FILE_REMOVED, uploadedById: 'u-editor' }),
      },
      dashboard: {
        findUnique: vi.fn().mockResolvedValue({
          document: makeDocWithFile(FILE_PUBLISHED),
        }),
      },
    } as unknown as PrismaService;
    const contributor = new HomeMediaFileAccessContributor(prisma);

    // Чужой файл вне home → null
    expect(await contributor.check(FILE_OTHER, 'u-reader')).toBeNull();
    // Файл есть в опубликованном документе Главной → доступен любому сотруднику
    expect(await contributor.check(FILE_PUBLISHED, 'u-reader')).toEqual({
      canView: true,
      canEdit: false,
      immutable: true,
    });
    // Файл удалён с Главной (нет в document) → чужому сотруднику не отдаётся
    expect(await contributor.check(FILE_REMOVED, 'u-reader')).toBeNull();
    // Но автор загрузки видит файл до сохранения документа
    expect(await contributor.check(FILE_REMOVED, 'u-editor')).toEqual({
      canView: true,
      canEdit: false,
      immutable: true,
    });
  });
});
