import { describe, expect, it, vi } from 'vitest';
import { Permission, type AuthUser } from '@nodus/contracts';

import type { TransactionRunner } from '../../../core/database/transaction-runner.js';
import type { StorageUsageRegistry } from '../../../core/ports/storage-usage.registry.js';
import type { FileStorageProvider } from '../file-storage.provider.js';
import type { FilesVersionsPruneRepository } from '../storage/files-versions-prune.repository.js';
import { StorageCleanupService } from './storage-cleanup.service.js';
import type { StorageIndexRepository } from './storage-index.repository.js';
import type { StorageIndexService } from './storage-index.service.js';
import type { StorageOverviewRepository } from './storage-overview.repository.js';
import type { StorageS3OrphansService } from './storage-s3-orphans.service.js';

const ACTOR = {
  id: '00000000-0000-4000-8000-000000000001',
  permissions: [Permission.PORTAL_SETTINGS_MANAGE, Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL],
} as AuthUser;

/** Собирает StorageCleanupService с моками зависимостей для модульных тестов (#1238, #1709). */
function makeService() {
  const indexRepo = {
    loadDerivedToRootMap: vi.fn().mockResolvedValue(new Map()),
  } as unknown as StorageIndexRepository;
  const overviewRepo = {
    sumReclaimableBytesByFileIds: vi.fn().mockResolvedValue({ count: 2, bytes: 1024 }),
  } as unknown as StorageOverviewRepository;
  const versionsPrune = {
    summarizeOldVersions: vi.fn().mockResolvedValue({ count: 3, bytes: 4096 }),
    pruneOldVersionsInTx: vi.fn().mockResolvedValue({
      deletingBlobs: [{ id: 'b-v1', storageKey: 'files/blobs/aa/bb/h-b-v1', size: 2000 }],
      legacyKeys: ['files/v2'],
      affectedCount: 2,
      fetchedRoots: 1,
      freedBytes: 3000,
    }),
  } as unknown as FilesVersionsPruneRepository;
  const s3Orphans = {
    getLastScanSummary: vi.fn().mockResolvedValue({ count: 0, bytes: 0, lastScanAt: null }),
    scan: vi.fn().mockResolvedValue({
      scannedKeys: 10,
      orphanCount: 1,
      orphanBytes: 512,
      scannedAt: '2026-12-12T10:00:00.000Z',
    }),
    purgeOrphans: vi.fn().mockResolvedValue({ affectedCount: 1, freedBytes: 512 }),
  } as unknown as StorageS3OrphansService;
  const indexService = {
    reindexAll: vi.fn().mockResolvedValue(undefined),
  } as unknown as StorageIndexService;
  const storage = {
    purgePermanently: vi.fn().mockImplementation(async (ids: string[], _actorId, opts) => {
      const tx = { fileObject: { findMany: vi.fn().mockResolvedValue([]) } };
      const kept = opts?.beforeMutate ? await opts.beforeMutate(tx, ids) : ids;
      return { affectedCount: kept.length, freedBytes: kept.length * 2048, affectedIds: kept };
    }),
    finalizeDeletingBlobs: vi.fn().mockResolvedValue(undefined),
  } as unknown as FileStorageProvider;
  const usageRegistry = {
    collectCleanupCandidates: vi.fn().mockResolvedValue({
      unclaimedAndExports: ['f1'],
      staleAvatarsAndPreviews: ['f2'],
    }),
    runCleanup: vi.fn().mockResolvedValue(['f-orphan', 'f-live', 'f-locked']),
    inspectFileIds: vi.fn().mockResolvedValue(
      new Map([
        ['f-live', { fileId: 'f-live', source: 'group_chat', locked: false, confidential: false }],
        ['f-locked', { fileId: 'f-locked', source: 'letter', locked: true, confidential: false }],
      ]),
    ),
  } as unknown as StorageUsageRegistry;
  const txRunner = {
    run: vi.fn((fn: (tx: unknown) => Promise<unknown>) =>
      fn({ fileObject: { findMany: vi.fn().mockResolvedValue([]) } }),
    ),
  } as unknown as TransactionRunner;

  const service = new StorageCleanupService(
    indexRepo,
    overviewRepo,
    versionsPrune,
    s3Orphans,
    indexService,
    storage,
    usageRegistry,
    txRunner,
  );
  return {
    service,
    versionsPrune,
    s3Orphans,
    indexService,
    storage,
    usageRegistry,
  };
}

describe('StorageCleanupService (#1238)', () => {
  it('pruneOldVersions финализирует CAS-блобы и legacy-ключи через storage и запускает переиндексацию', async () => {
    const { service, storage, indexService } = makeService();
    const res = await service.pruneOldVersions();
    expect(res).toEqual({ affectedCount: 2, freedBytes: 3000 });
    expect(storage.finalizeDeletingBlobs).toHaveBeenCalledWith(
      [{ id: 'b-v1', storageKey: 'files/blobs/aa/bb/h-b-v1', size: 2000 }],
      ['files/v2'],
    );
    expect(indexService.reindexAll).toHaveBeenCalledWith({ silentIfBusy: true });
  });

  it('cleanupUnclaimedAndExports защищает живые и locked файлы под beforeMutate, удаляя только беспривязные (#1709)', async () => {
    const { service, storage, usageRegistry } = makeService();
    const res = await service.cleanupUnclaimedAndExports(ACTOR);
    expect(usageRegistry.runCleanup).toHaveBeenCalledWith('unclaimed-and-exports');
    expect(storage.purgePermanently).toHaveBeenCalledWith(
      ['f-orphan', 'f-live', 'f-locked'],
      ACTOR.id,
      expect.objectContaining({
        reportExcludeConfidential: true,
        beforeMutate: expect.any(Function),
      }),
    );
    expect(res).toEqual({ affectedCount: 1, freedBytes: 2048 });
  });

  it('cleanupStaleAvatarsAndPreviews при пустом списке или только locked возвращает нули', async () => {
    const { service, storage, usageRegistry } = makeService();
    vi.mocked(usageRegistry.runCleanup).mockResolvedValueOnce([]);
    expect(await service.cleanupStaleAvatarsAndPreviews(ACTOR)).toEqual({
      affectedCount: 0,
      freedBytes: 0,
    });
    expect(storage.purgePermanently).not.toHaveBeenCalled();

    vi.mocked(usageRegistry.runCleanup).mockResolvedValueOnce(['f-locked']);
    expect(await service.cleanupStaleAvatarsAndPreviews(ACTOR)).toEqual({
      affectedCount: 0,
      freedBytes: 0,
    });
  });

  it('scanS3Orphans и purgeS3Orphans делегируют в StorageS3OrphansService', async () => {
    const { service, s3Orphans } = makeService();
    const scan = await service.scanS3Orphans();
    expect(scan.orphanCount).toBe(1);
    const purged = await service.purgeS3Orphans();
    expect(purged).toEqual({ affectedCount: 1, freedBytes: 512 });
    expect(s3Orphans.scan).toHaveBeenCalledTimes(1);
    expect(s3Orphans.purgeOrphans).toHaveBeenCalledTimes(1);
  });

  it('pruneOldVersions(false) передаёт must-be-fresh beforePrune и пропускает confidential-файлы в skippedIds', async () => {
    const { service, versionsPrune, usageRegistry } = makeService();
    vi.mocked(usageRegistry.inspectFileIds).mockResolvedValueOnce(
      new Map([
        [
          'f-open',
          {
            fileId: 'f-open',
            source: 'group_chat',
            contextId: null,
            contextLabel: null,
            locked: false,
            confidential: false,
          },
        ],
        [
          'f-conf',
          {
            fileId: 'f-conf',
            source: 'letter',
            contextId: null,
            contextLabel: null,
            locked: true,
            confidential: true,
          },
        ],
      ]),
    );
    let filtered: string[] = [];
    vi.mocked(versionsPrune.pruneOldVersionsInTx).mockImplementationOnce(async (_tx, opts) => {
      filtered = opts?.beforePrune ? await opts.beforePrune(['f-open', 'f-conf']) : [];
      return {
        deletingBlobs: [],
        legacyKeys: [],
        affectedCount: 1,
        fetchedRoots: 2,
        freedBytes: 100,
      };
    });

    const res = await service.pruneOldVersions(false);
    expect(filtered).toEqual(['f-open']);
    expect(res).toEqual({ affectedCount: 1, freedBytes: 100 });
  });
});
