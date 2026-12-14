import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, FILE_EVENTS, Permission, type AuthUser } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { mergeStorageUsage } from '../../../core/ports/storage-usage.registry.js';
import { StorageAdminService } from './storage-admin.service.js';
import { classifyFileCategory, extractFileExtension } from './storage-category.util.js';
import { parseSafeStorageCursor } from './storage-owners.util.js';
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
const FILE_ID_2 = '55000000-0000-4000-8000-000000000102';
const USER_ID_1 = '55000000-0000-4000-8000-000000000201';

function buildService(overrides?: {
  usageMap?: Map<string, unknown>;
  userExists?: boolean;
  trashBatches?: string[][];
}) {
  const storage = {
    trash: vi.fn(
      async (
        ids: string[],
        opts: { beforeMutate?: (tx: unknown, locked: string[]) => Promise<void> },
      ) => {
        if (opts.beforeMutate) await opts.beforeMutate({}, ids);
        return { affectedCount: ids.length, freedBytes: 1024, affectedIds: ids };
      },
    ),
    restore: vi.fn(
      async (
        ids: string[],
        _actorId: string | null,
        opts?: { beforeMutate?: (tx: unknown, locked: string[]) => Promise<void> },
      ) => {
        if (opts?.beforeMutate) await opts.beforeMutate({}, ids);
        return { affectedCount: ids.length, restoredBytes: 1024, affectedIds: ids };
      },
    ),
    purgePermanently: vi.fn(
      async (
        ids: string[],
        _actorId: string | null,
        opts?: {
          onlyTrashed?: boolean;
          beforeMutate?: (tx: unknown, locked: string[]) => Promise<string[]>;
        },
      ) => {
        const finalIds = opts?.beforeMutate ? await opts.beforeMutate({}, ids) : ids;
        return { affectedCount: finalIds.length, freedBytes: 1024, affectedIds: finalIds };
      },
    ),
    finalizeDeletingBlobs: vi.fn(async () => undefined),
  };
  let batchIdx = 0;
  const trashRepo = {
    lockAllTrashBatch: vi.fn(async (_tx: unknown, _limit: number, skipIds: string[] = []) => {
      const next = overrides?.trashBatches?.[batchIdx++] ?? [];
      return next.filter((id) => !skipIds.includes(id));
    }),
    collectAndDeleteInTx: vi.fn(async (_tx: unknown, ids: string[]) => ({
      deletingBlobs: [],
      legacyKeys: ids.map((id) => `files/${id}`),
      deletedIds: ids,
      allDeletedIds: ids,
      freedBytes: ids.length * 512,
    })),
    invalidateMetaCache: vi.fn(),
  };
  const usageRegistry = {
    inspectFileIds: vi.fn(async () => overrides?.usageMap ?? new Map()),
  };
  const eventBus = { emit: vi.fn(async () => undefined) };
  const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) };
  const overviewRepo = {
    readUserTotals: vi.fn(async () => ({ totalBytes: 5_000_000, directBytes: 4_000_000 })),
    listUsers: vi.fn(async () => ({ items: [], nextCursor: null, totalCount: 0 })),
    readOverviewAggregates: vi.fn(async () => ({
      activeCount: 10,
      activeBytes: 10_000,
      versionsBytes: 2_000,
      derivativesBytes: 1_000,
      trashCount: 2,
      trashBytes: 3_000,
      physicalTotalBytes: 12_000,
      uniqueBlobsCount: 6,
      reclaimableTrashBytes: 1_500,
      bySource: [],
      byCategory: [],
      monthlyGrowth: [],
      topUsers: [],
      indexedAt: '2026-12-14T10:00:00.000Z',
    })),
  };
  const metrics = {
    readDiskStats: vi.fn(async () => ({
      available: true,
      totalBytes: 100_000,
      usedBytes: 20_000,
      freeBytes: 80_000,
      usedPercent: 20,
      mountPath: '/',
    })),
    readDatabaseStats: vi.fn(async () => ({ totalBytes: 1000, groups: [] })),
    readBackupStatus: vi.fn(async () => null),
  };
  const cleanupService = {
    summary: vi.fn(async () => ({
      oldVersions: { count: 1, bytes: 500 },
      unclaimedAndExports: { count: 0, bytes: 0 },
      staleAvatarsAndPreviews: { count: 0, bytes: 0 },
      s3Orphans: null,
    })),
  };
  const indexService = {
    ensureIndexPopulated: vi.fn(async () => undefined),
    indexUnindexedTrashFiles: vi.fn(async () => undefined),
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
    cleanupService as never,
    indexService as never,
    metrics as never,
    storage as never,
    trashRepo as never,
    usageRegistry as never,
    txRunner as never,
    eventBus as never,
    userProfiles as never,
  );
  return { service, storage, trashRepo, overviewRepo, eventBus };
}

describe('StorageAdminService & helpers (#1238)', () => {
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

  it('отклоняет перемещение официального письма в корзину с 409 STORAGE_FILE_PROTECTED внутри tx', async () => {
    const { service } = buildService({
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
  });

  it('отклоняет удаление и восстановление конфиденциального файла без права (403)', async () => {
    const { service } = buildService({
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
    await expect(service.restoreFiles([FILE_ID_1], ADMIN_NO_CONF)).rejects.toBeInstanceOf(
      DomainException,
    );
  });

  it('purgeFiles передаёт onlyTrashed=true (нельзя удалить активный файл в обход корзины)', async () => {
    const { service, storage } = buildService();
    await service.purgeFiles([FILE_ID_1], ADMIN_WITH_CONF);
    expect(storage.purgePermanently).toHaveBeenCalledWith(
      [FILE_ID_1],
      ADMIN_WITH_CONF.id,
      expect.objectContaining({ onlyTrashed: true }),
    );
  });

  it('emptyTrash пропускает конфиденциальные файлы без права и публикует file.purged + file.text_purged', async () => {
    const { service, trashRepo, eventBus, storage } = buildService({
      trashBatches: [[FILE_ID_1, FILE_ID_2]],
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

    const res = await service.emptyTrash(ADMIN_NO_CONF);
    expect(res).toEqual({ affectedCount: 1, freedBytes: 512 });
    expect(trashRepo.collectAndDeleteInTx).toHaveBeenCalledWith(
      expect.anything(),
      [FILE_ID_2],
      expect.objectContaining({ onlyTrashed: true, onlyRoots: true }),
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      FILE_EVENTS.TEXT_PURGED,
      { fileIds: [FILE_ID_2] },
      expect.anything(),
    );
    expect(trashRepo.invalidateMetaCache).toHaveBeenCalledWith([FILE_ID_2]);
    expect(storage.finalizeDeletingBlobs).toHaveBeenCalledWith([], [`files/${FILE_ID_2}`]);
  });

  it('overview считает физический объём SILO, экономию (savedBytes/savedPercent) и reclaimableTrashBytes (#1504)', async () => {
    const { service } = buildService();
    const res = await service.overview();
    // logical = 10000 + 2000 + 1000 + 3000 = 16000; physical = 12000 → saved = 4000 (25%)
    expect(res.silo.totalBytes).toBe(12_000);
    expect(res.silo.logicalBytes).toBe(16_000);
    expect(res.silo.savedBytes).toBe(4_000);
    expect(res.silo.savedPercent).toBe(25);
    expect(res.silo.uniqueBlobsCount).toBe(6);
    expect(res.silo.reclaimableTrashBytes).toBe(1_500);
  });

  it('notifyUser использует точечный readUserTotals и троттлит повторный запрос (429)', async () => {
    const { service, overviewRepo, eventBus } = buildService();
    await expect(service.notifyUser(USER_ID_1, 'Проверьте видео', ADMIN_NO_CONF)).resolves.toEqual({
      sent: true,
    });
    expect(overviewRepo.readUserTotals).toHaveBeenCalledWith(USER_ID_1);
    expect(overviewRepo.listUsers).not.toHaveBeenCalled();
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      FILE_EVENTS.STORAGE_NOTICE,
      expect.objectContaining({ targetUserId: USER_ID_1, usedBytes: 5_000_000 }),
      expect.anything(),
    );

    await expect(service.notifyUser(USER_ID_1, 'Повтор', ADMIN_NO_CONF)).rejects.toMatchObject({
      code: ErrorCode.STORAGE_NOTIFY_RATE_LIMITED,
      httpStatus: 429,
    });
  });

  it('readDiskStats не утекает process.cwd() в mountPath при незаданном STORAGE_DISK_PATH', async () => {
    const prev = process.env.STORAGE_DISK_PATH;
    delete process.env.STORAGE_DISK_PATH;
    try {
      const metrics = new StorageSystemMetricsService({} as never);
      const disk = await metrics.readDiskStats();
      expect(disk.mountPath).toBe('');
    } finally {
      if (prev !== undefined) process.env.STORAGE_DISK_PATH = prev;
    }
  });
});
