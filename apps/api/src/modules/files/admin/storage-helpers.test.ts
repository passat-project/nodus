import { describe, expect, it } from 'vitest';

import { mergeStorageUsage } from '../../../core/ports/storage-usage.registry.js';
import { classifyFileCategory, extractFileExtension } from './storage-category.util.js';
import { fileOrderSql, parseSafeStorageCursor, trashOrderSql } from './storage-owners.util.js';
import { classifyDatabaseTable } from './storage-system-metrics.service.js';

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
      expect(fileOrderSql(sort).sql).toContain('fo.id ASC');
    }
    const trashSorts = ['deletedAt:desc', 'deletedAt:asc', 'totalBytes:desc'] as const;
    for (const sort of trashSorts) {
      expect(trashOrderSql(sort).sql).toContain('fo.id ASC');
    }
  });
});
