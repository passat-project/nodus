import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, FILE_EVENTS, Permission, type AuthUser } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { mergeStorageUsage } from '../../../core/ports/storage-usage.registry.js';
import { StorageAdminService } from './storage-admin.service.js';
import { classifyFileCategory, extractFileExtension } from './storage-category.util.js';
import {
  classifyDatabaseTable,
  StorageSystemMetricsService,
} from './storage-system-metrics.service.js';

const ADMIN_NO_CONF: AuthUser = {
  id: '55000000-0000-4000-8000-000000000001',
  email: 'admin@nodus.by',
  displayName: 'Админ',
  permissions: [Permission.PORTAL_SETTINGS_MANAGE],
};

const ADMIN_WITH_CONF: AuthUser = {
  ...ADMIN_NO_CONF,
  permissions: [Permission.PORTAL_SETTINGS_MANAGE, Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL],
};

const FILE_ID_1 = '55000000-0000-4000-8000-000000000101';
const USER_ID_1 = '55000000-0000-4000-8000-000000000201';

function buildService(overrides?: { usageMap?: Map<string, unknown>; userExists?: boolean }) {
  const storage = {
    trash: vi.fn(async () => ({ affectedCount: 1, freedBytes: 1024, affectedIds: [FILE_ID_1] })),
    restore: vi.fn(async () => ({
      affectedCount: 1,
      restoredBytes: 1024,
      affectedIds: [FILE_ID_1],
    })),
    purgePermanently: vi.fn(async () => ({
      affectedCount: 1,
      freedBytes: 1024,
      affectedIds: [FILE_ID_1],
    })),
  };
  const usageRegistry = {
    inspectFileIds: vi.fn(async () => overrides?.usageMap ?? new Map()),
  };
  const eventBus = { emit: vi.fn(async () => undefined) };
  const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) };
  const overviewRepo = {
    listUsers: vi.fn(async () => ({
      items: [{ userId: USER_ID_1, totalBytes: 5_000_000, directBytes: 4_000_000 }],
      nextCursor: null,
      totalCount: 1,
    })),
  };
  const userProfiles = {
    findRefs: vi.fn(async () =>
      overrides?.userExists === false
        ? []
        : [{ id: USER_ID_1, displayName: 'Сотрудник', avatarUrl: null }],
    ),
  };

  const service = new StorageAdminService(
    overviewRepo as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    storage as never,
    {} as never,
    usageRegistry as never,
    txRunner as never,
    eventBus as never,
    userProfiles as never,
  );
  return { service, storage, eventBus };
}

describe('StorageAdminService & helpers (#1238)', () => {
  it('классифицирует расширения и категории файлов включая BIM/облака точек', () => {
    expect(extractFileExtension('Облёт_4K.MP4')).toBe('mp4');
    expect(extractFileExtension('README')).toBe('');
    expect(classifyFileCategory('Облёт.mp4', 'video/mp4')).toBe('video');
    expect(classifyFileCategory('Сканирование.e57', 'application/octet-stream')).toBe('pdf_cad');
    expect(classifyFileCategory('Чертёж.dwg', 'application/octet-stream')).toBe('pdf_cad');
    expect(classifyFileCategory('Смета.xlsx', 'application/octet-stream')).toBe('office');
    expect(classifyFileCategory('Архив.7z', 'application/octet-stream')).toBe('archive');
    expect(classifyFileCategory('Голосовое.ogg', 'audio/ogg')).toBe('audio');
    expect(classifyFileCategory('Фото.webp', 'image/webp')).toBe('image');
    expect(classifyFileCategory('dump.bin', 'application/octet-stream')).toBe('other');
  });

  it('группирует таблицы PostgreSQL по 6 подсистемам', () => {
    expect(classifyDatabaseTable('search_chunks')).toBe('search');
    expect(classifyDatabaseTable('file_text_pages')).toBe('ocr');
    expect(classifyDatabaseTable('message_attachments')).toBe('chat');
    expect(classifyDatabaseTable('tasks')).toBe('tasks_projects');
    expect(classifyDatabaseTable('letters')).toBe('correspondence');
    expect(classifyDatabaseTable('audit_logs')).toBe('system');
  });

  it('приоритетная склейка mergeStorageUsage всегда сохраняет замок официального письма и confidential', () => {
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

  it('отклоняет перемещение официального письма в корзину с 409 STORAGE_FILE_PROTECTED', async () => {
    const { service, storage } = buildService({
      usageMap: new Map([
        [
          FILE_ID_1,
          {
            fileId: FILE_ID_1,
            source: 'letter',
            contextId: 'l-1',
            contextLabel: 'Письмо Вх-118',
            locked: true,
            confidential: false,
          },
        ],
      ]),
    });

    await expect(service.trashFiles([FILE_ID_1], ADMIN_WITH_CONF)).rejects.toMatchObject({
      code: ErrorCode.STORAGE_FILE_PROTECTED,
      httpStatus: 409,
    });
    expect(storage.trash).not.toHaveBeenCalled();
  });

  it('отклоняет удаление конфиденциального файла без права correspondence.view_confidential (403)', async () => {
    const { service, storage } = buildService({
      usageMap: new Map([
        [
          FILE_ID_1,
          {
            fileId: FILE_ID_1,
            source: 'letter_chat',
            contextId: 'c-1',
            contextLabel: 'Секретное',
            locked: false,
            confidential: true,
          },
        ],
      ]),
    });

    await expect(service.trashFiles([FILE_ID_1], ADMIN_NO_CONF)).rejects.toBeInstanceOf(
      DomainException,
    );
    expect(storage.trash).not.toHaveBeenCalled();
  });

  it('отправляет уведомление сотруднику и троттлит повторный запрос в пределах 24 ч (429)', async () => {
    const { service, eventBus } = buildService();
    await expect(service.notifyUser(USER_ID_1, 'Проверьте видео', ADMIN_NO_CONF)).resolves.toEqual({
      sent: true,
    });
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      FILE_EVENTS.STORAGE_NOTICE,
      expect.objectContaining({ targetUserId: USER_ID_1, note: 'Проверьте видео' }),
      expect.anything(),
    );

    await expect(service.notifyUser(USER_ID_1, 'Повтор', ADMIN_NO_CONF)).rejects.toMatchObject({
      code: ErrorCode.STORAGE_NOTIFY_RATE_LIMITED,
      httpStatus: 429,
    });
  });

  it('readBackupStatus мягко возвращает null при отсутствии пути без 500', async () => {
    const prev = process.env.STORAGE_BACKUP_STATUS_PATH;
    delete process.env.STORAGE_BACKUP_STATUS_PATH;
    try {
      const metrics = new StorageSystemMetricsService({} as never);
      await expect(metrics.readBackupStatus()).resolves.toBeNull();
    } finally {
      if (prev !== undefined) process.env.STORAGE_BACKUP_STATUS_PATH = prev;
    }
  });
});
