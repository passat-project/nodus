import { describe, expect, it, vi } from 'vitest';

import type { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { FileBlobsRepository } from './file-blobs.repository.js';
import { FilesVersionsPruneRepository } from './files-versions-prune.repository.js';

describe('FilesVersionsPruneRepository (#1238, #1504)', () => {
  it('summarizeOldVersions суммирует число версий и реально освобождаемые байты (CAS + legacy)', async () => {
    const prisma = {
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([{ cnt: 4n }])
        .mockResolvedValueOnce([{ bytes: 6000n }])
        .mockResolvedValueOnce([{ bytes: 2192n }]),
    } as unknown as PrismaService;
    const blobsRepo = {} as FileBlobsRepository;
    const repo = new FilesVersionsPruneRepository(prisma, blobsRepo);
    expect(await repo.summarizeOldVersions()).toEqual({ count: 4, bytes: 8192 });
  });

  it('pruneOldVersionsInTx при отсутствии кандидатов возвращает пустой результат', async () => {
    const repo = new FilesVersionsPruneRepository({} as PrismaService, {} as FileBlobsRepository);
    const tx = { $queryRaw: vi.fn().mockResolvedValue([]) } as unknown as TransactionClient;
    expect(await repo.pruneOldVersionsInTx(tx)).toEqual({
      deletingBlobs: [],
      legacyKeys: [],
      affectedCount: 0,
      fetchedRoots: 0,
      freedBytes: 0,
    });
  });

  it('pruneOldVersionsInTx батчево удаляет старые версии/дериваты и переводит 0-ссылочные CAS-блобы в deleting', async () => {
    const blobsRepo = {
      markOrphanedBlobsDeletingInTx: vi
        .fn()
        .mockResolvedValue([
          { id: 'blob-old-1', storageKey: 'files/blobs/aa/bb/h-blob-old-1', size: 1000 },
        ]),
    } as unknown as FileBlobsRepository;
    const repo = new FilesVersionsPruneRepository({} as PrismaService, blobsRepo);

    const tx = {
      $queryRaw: vi
        .fn()
        // 1. Заблокированные файлы-кандидаты
        .mockResolvedValueOnce([{ id: 'file-1', version: 3, key: 'files/current-v3' }])
        // 2. Батчевая выборка старых версий (CAS + legacy + совпадение с current key)
        .mockResolvedValueOnce([
          {
            id: 'ver-1',
            file_object_id: 'file-1',
            key: 'files/blobs/aa/bb/h-blob-old-1',
            blob_id: 'blob-old-1',
            size: 1000,
          },
          {
            id: 'ver-2',
            file_object_id: 'file-1',
            key: 'files/current-v3',
            blob_id: null,
            size: 2000,
          },
          {
            id: 'ver-3',
            file_object_id: 'file-1',
            key: 'files/legacy-v1',
            blob_id: null,
            size: 700,
          },
        ])
        // 3. Батчевая выборка старых производных
        .mockResolvedValueOnce([
          {
            id: 'der-1',
            file_object_id: 'file-1',
            key: 'files/old-v1-pdf',
            blob_id: null,
            size: 500,
          },
          { id: 'der-2', file_object_id: 'file-1', key: null, blob_id: null, size: 100 },
        ]),
      fileVersion: { deleteMany: vi.fn().mockResolvedValue({ count: 3 }) },
      fileDerivative: { deleteMany: vi.fn().mockResolvedValue({ count: 2 }) },
    } as unknown as TransactionClient;

    const res = await repo.pruneOldVersionsInTx(tx);
    expect(res).toEqual({
      deletingBlobs: [
        { id: 'blob-old-1', storageKey: 'files/blobs/aa/bb/h-blob-old-1', size: 1000 },
      ],
      legacyKeys: ['files/legacy-v1', 'files/old-v1-pdf'],
      affectedCount: 3,
      fetchedRoots: 1,
      // 1000 (CAS blob) + 700 (legacy v1) + 500 (legacy pdf); current-v3 не считается!
      freedBytes: 2200,
    });
    expect(tx.fileVersion.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['ver-1', 'ver-2', 'ver-3'] } },
    });
    expect(tx.fileDerivative.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['der-1', 'der-2'] } },
    });
    expect(blobsRepo.markOrphanedBlobsDeletingInTx).toHaveBeenCalledWith(
      tx,
      new Set(['blob-old-1']),
    );
  });
});
