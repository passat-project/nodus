import { describe, expect, it, vi } from 'vitest';

import { mergeStorageUsage } from '../../../core/ports/storage-usage.registry.js';
import { classifyFileCategory, extractFileExtension } from './storage-category.util.js';
import {
  expandGroupFileIdsQuery,
  listFileUsagesQuery,
  readTopSavedFilesQuery,
} from './storage-group-query.repository.js';
import { fileOrderSql, parseSafeStorageCursor, trashOrderSql } from './storage-owners.util.js';
import { StorageQueryRepository } from './storage-query.repository.js';
import { classifyDatabaseTable } from './storage-system-metrics.service.js';
import { listTrashQuery } from './storage-trash-query.repository.js';

const FILE_ID_1 = '55000000-0000-4000-8000-000000000101';

/** Тесты чистых утилит админки хранилища (#1238). */
describe('StorageAdmin helpers (#1238)', () => {
  it('классифицирует расширения, категории файлов и безопасно ограничивает курсор', () => {
    expect(extractFileExtension('Облёт_4K.MP4')).toBe('mp4');
    expect(extractFileExtension('README')).toBe('');
    expect(classifyFileCategory('Облёт.mp4', 'video/mp4')).toBe('video');
    expect(classifyFileCategory('Сканирование.e57', 'application/octet-stream')).toBe('pdf_cad');
    expect(classifyFileCategory('Смета.xlsx', 'application/octet-stream')).toBe('office');
    expect(classifyFileCategory('Архив.7z', 'application/octet-stream')).toBe('archive');
    expect(parseSafeStorageCursor('25')).toBe(25);
    expect(parseSafeStorageCursor('99999999999999999999')).toBe(0);
    expect(parseSafeStorageCursor('999999')).toBe(100_000);
    expect(parseSafeStorageCursor('-5')).toBe(0);
  });

  it('группирует таблицы PostgreSQL по 6 подсистемам', () => {
    expect(classifyDatabaseTable('search_chunks')).toBe('search');
    expect(classifyDatabaseTable('file_text_pages')).toBe('ocr');
    expect(classifyDatabaseTable('message_attachments')).toBe('chat');
    expect(classifyDatabaseTable('tasks')).toBe('tasks_projects');
    expect(classifyDatabaseTable('letters')).toBe('correspondence');
    expect(classifyDatabaseTable('audit_logs')).toBe('system');
  });

  it('приоритетная склейка mergeStorageUsage сохраняет замок официального письма и confidential', () => {
    const merged = mergeStorageUsage(
      {
        fileId: FILE_ID_1,
        source: 'direct_chat',
        contextId: null,
        contextLabel: 'Личный чат',
        locked: false,
        confidential: false,
      },
      {
        fileId: FILE_ID_1,
        source: 'letter',
        contextId: 'l-1',
        contextLabel: 'Письмо Вх-10',
        locked: true,
        confidential: true,
      },
    );
    expect(merged.source).toBe('letter');
    expect(merged.locked).toBe(true);
    expect(merged.confidential).toBe(true);
  });

  it('формирует SQL-сортировки fileOrderSql и trashOrderSql для всех поддерживаемых направлений', () => {
    const fileSorts = [
      'totalBytes:desc',
      'totalBytes:asc',
      'createdAt:desc',
      'createdAt:asc',
      'name:asc',
      'name:desc',
    ] as const;
    for (const sort of fileSorts) {
      expect(fileOrderSql(sort).sql).toContain('g.id ASC');
    }
    const trashSorts = ['deletedAt:desc', 'deletedAt:asc', 'totalBytes:desc'] as const;
    for (const sort of trashSorts) {
      expect(trashOrderSql(sort).sql).toContain('g.id ASC');
    }
  });

  it('listFileUsagesQuery, expandGroupFileIdsQuery и readTopSavedFilesQuery соблюдают fail-closed и возвращают агрегаты', async () => {
    const ownerId = '55000000-0000-4000-8000-000000000201';
    const blobId = '55000000-0000-4000-8000-000000000301';
    const fileId2 = '55000000-0000-4000-8000-000000000102';
    const now = new Date('2026-12-10T10:00:00.000Z');
    const prisma = {
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([{ id: FILE_ID_1, blobId }])
        .mockResolvedValueOnce([{ cnt: 2n }])
        .mockResolvedValueOnce([
          {
            id: FILE_ID_1,
            name: 'Чертёж.pdf',
            source: 'direct_chat',
            contextLabel: 'Личный чат',
            ownerId,
            createdAt: now,
            locked: false,
            versionCount: 1,
          },
          {
            id: fileId2,
            name: 'Чертёж (1).pdf',
            source: 'group_chat',
            contextLabel: 'Общий чат',
            ownerId,
            createdAt: now,
            locked: false,
            versionCount: 1,
          },
        ])
        .mockResolvedValueOnce([{ id: FILE_ID_1 }, { id: fileId2 }])
        .mockResolvedValueOnce([
          {
            id: FILE_ID_1,
            name: 'Чертёж.pdf',
            mime: 'application/pdf',
            category: 'pdf_cad',
            copyCount: 3,
            physicalBytes: 1000n,
            savedBytes: 2000n,
          },
        ]),
    };
    const userProfiles = {
      findRefs: vi
        .fn()
        .mockResolvedValue([{ id: ownerId, displayName: 'Иванов И.', avatarUrl: null }]),
      findExportProfiles: vi.fn().mockResolvedValue([{ id: ownerId, departmentName: 'ГИП' }]),
    };

    const usages = await listFileUsagesQuery(
      prisma as never,
      userProfiles as never,
      FILE_ID_1,
      false,
    );
    expect(usages.totalCount).toBe(2);
    expect(usages.items[1]?.name).toBe('Чертёж (1).pdf');
    expect(usages.items[0]?.owner.departmentName).toBe('ГИП');

    const expanded = await expandGroupFileIdsQuery(prisma as never, [FILE_ID_1], false, false);
    expect(expanded).toEqual([FILE_ID_1, fileId2]);
    expect(await expandGroupFileIdsQuery(prisma as never, [], false, true)).toEqual([]);

    const top = await readTopSavedFilesQuery(prisma as never, false);
    expect(top).toHaveLength(1);
    expect(top[0]).toMatchObject({ copyCount: 3, physicalBytes: 1000, savedBytes: 2000 });
  });

  it('listFileUsagesQuery бросает 404 при недоступном/невидимом файле', async () => {
    const prisma = { $queryRaw: vi.fn().mockResolvedValueOnce([]) };
    const userProfiles = { findRefs: vi.fn(), findExportProfiles: vi.fn() };
    await expect(
      listFileUsagesQuery(prisma as never, userProfiles as never, FILE_ID_1, false),
    ).rejects.toThrow(/File not found/);
  });

  it('StorageQueryRepository.listFiles и listTrashQuery группируют копии и гидратируют владельцев', async () => {
    const owner1 = '55000000-0000-4000-8000-000000000201';
    const owner2 = '55000000-0000-4000-8000-000000000202';
    const now = new Date('2026-12-10T10:00:00.000Z');
    const prisma = {
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([{ cnt: 1n, sumBytes: 5000n }])
        .mockResolvedValueOnce([
          {
            id: FILE_ID_1,
            name: 'Чертёж.pdf',
            mime: 'application/pdf',
            size: 5000,
            createdAt: now,
            ownerId: owner1,
            ownerIds: [owner1, owner2],
            source: 'direct_chat',
            sources: ['direct_chat', 'group_chat'],
            category: 'pdf_cad',
            contextLabel: null,
            locked: false,
            versionsBytes: 0n,
            derivativesBytes: 0n,
            totalBytes: 5000n,
            versionCount: 1,
            copyCount: 2,
          },
        ])
        .mockResolvedValueOnce([{ cnt: 1n, sumBytes: 5000n }])
        .mockResolvedValueOnce([
          {
            id: FILE_ID_1,
            name: 'Чертёж.pdf',
            mime: 'application/pdf',
            size: 5000,
            ownerId: owner1,
            ownerIds: [owner1, owner2],
            deletedAt: now,
            deletedBy: owner1,
            deletedReason: 'admin_cleanup',
            source: 'direct_chat',
            sources: ['direct_chat'],
            category: 'pdf_cad',
            contextLabel: null,
            totalBytes: 5000n,
            copyCount: 2,
            activeCopiesCount: 1,
          },
        ]),
    };
    const userProfiles = {
      searchByDisplayName: vi.fn().mockResolvedValue([{ id: owner1 }]),
      findRefs: vi.fn().mockResolvedValue([
        { id: owner1, displayName: 'Иванов И.', avatarUrl: null },
        { id: owner2, displayName: 'Петров П.', avatarUrl: null },
      ]),
      findExportProfiles: vi.fn().mockResolvedValue([{ id: owner1, departmentName: 'ГИП' }]),
    };

    const repo = new StorageQueryRepository(prisma as never, userProfiles as never);
    const list = await repo.listFiles(
      {
        limit: 50,
        sort: 'totalBytes:desc',
        ownerId: owner1,
        source: 'direct_chat',
        category: 'pdf_cad',
        minBytes: 1000,
        olderDays: 1,
        q: 'Чертёж',
      },
      false,
    );
    expect(list.totalCount).toBe(1);
    expect(list.items[0]?.owners).toHaveLength(2);
    expect(list.items[0]?.sources).toEqual(['direct_chat', 'group_chat']);
    expect(list.items[0]?.copyCount).toBe(2);

    const trash = await listTrashQuery(
      prisma as never,
      userProfiles as never,
      { limit: 50, sort: 'deletedAt:desc', reason: 'admin_cleanup', q: 'Чертёж' },
      false,
    );
    expect(trash.totalCount).toBe(1);
    expect(trash.items[0]?.activeCopiesCount).toBe(1);
    expect(trash.items[0]?.owners).toHaveLength(2);
  });
});
