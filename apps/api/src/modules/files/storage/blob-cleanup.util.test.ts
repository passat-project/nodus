import { describe, expect, it, vi } from 'vitest';

import {
  cleanupStuckDeletingBatchOp,
  collectDeletionCandidates,
  finalizeDeletingBlobsOp,
} from './blob-cleanup.util.js';

const BLOB_A = {
  id: '00000000-0000-4000-8000-0000000000a1',
  storageKey: 'files/blobs/aa/aa/a',
  size: 100,
};
const BLOB_B = {
  id: '00000000-0000-4000-8000-0000000000b2',
  storageKey: 'files/blobs/bb/bb/b',
  size: 200,
};

function makeDeps() {
  return {
    driver: { remove: vi.fn(async () => undefined) },
    blobsRepo: {
      deleteDeletingByIds: vi.fn(async (ids: readonly string[]) => ids.length),
      findStuckDeleting: vi.fn(async () => []),
    },
    logger: { warn: vi.fn() },
  };
}

/** Unit-тесты fail-soft уборки CAS-блобов и разбора кандидатов на удаление (#1504). */
describe('blob-cleanup.util (#1504)', () => {
  it('finalizeDeletingBlobsOp удаляет legacy-ключи и CAS-блобы и снимает deleting-строки', async () => {
    const deps = makeDeps();
    const res = await finalizeDeletingBlobsOp(
      deps as never,
      [BLOB_A, BLOB_B],
      ['files/old-1', 'files/old-1', ''],
    );
    expect(res).toEqual({ deletedBlobs: 2, failed: false });
    expect(deps.driver.remove).toHaveBeenNthCalledWith(1, ['files/old-1']);
    expect(deps.driver.remove).toHaveBeenNthCalledWith(2, [BLOB_A.storageKey, BLOB_B.storageKey]);
    expect(deps.blobsRepo.deleteDeletingByIds).toHaveBeenCalledWith([BLOB_A.id, BLOB_B.id]);
  });

  it('finalizeDeletingBlobsOp fail-soft обрабатывает сбои SILO (legacy и CAS) и сбой БД', async () => {
    const deps = makeDeps();
    deps.driver.remove
      .mockRejectedValueOnce(new Error('legacy s3 err'))
      .mockResolvedValueOnce(undefined);
    const partial = await finalizeDeletingBlobsOp(deps as never, [BLOB_A], ['files/leg']);
    expect(partial).toEqual({ deletedBlobs: 1, failed: true });
    expect(deps.logger.warn).toHaveBeenCalled();

    // Сбой удаления CAS-блобов: строки deleting остаются в БД для sweeper.
    const depsS3Fail = makeDeps();
    depsS3Fail.driver.remove.mockRejectedValueOnce(new Error('s3 down'));
    const s3Fail = await finalizeDeletingBlobsOp(depsS3Fail as never, [BLOB_A], []);
    expect(s3Fail).toEqual({ deletedBlobs: 0, failed: true });
    expect(depsS3Fail.blobsRepo.deleteDeletingByIds).not.toHaveBeenCalled();

    // Сбой БД после успешного удаления из SILO.
    const depsDbFail = makeDeps();
    depsDbFail.blobsRepo.deleteDeletingByIds.mockRejectedValueOnce(new Error('db down'));
    const dbFail = await finalizeDeletingBlobsOp(depsDbFail as never, [BLOB_A], []);
    expect(dbFail).toEqual({ deletedBlobs: 0, failed: true });
    expect(depsDbFail.logger.warn).toHaveBeenCalled();
  });

  it('cleanupStuckDeletingBatchOp пачкой удаляет зависшие блобы и делает поштучный fallback при сбое', async () => {
    const emptyDeps = makeDeps();
    expect(await cleanupStuckDeletingBatchOp(emptyDeps as never, 5, 100)).toEqual({
      scanned: 0,
      deleted: 0,
      failedIds: [],
    });

    const okDeps = makeDeps();
    okDeps.blobsRepo.findStuckDeleting.mockResolvedValueOnce([BLOB_A, BLOB_B] as never);
    expect(await cleanupStuckDeletingBatchOp(okDeps as never, 5, 100)).toEqual({
      scanned: 2,
      deleted: 2,
      failedIds: [],
    });

    // Батч падает → поштучно BLOB_A удалён, BLOB_B упал → снимаем только BLOB_A и возвращаем failedIds.
    const fbDeps = makeDeps();
    fbDeps.blobsRepo.findStuckDeleting.mockResolvedValueOnce([BLOB_A, BLOB_B] as never);
    fbDeps.driver.remove
      .mockRejectedValueOnce(new Error('batch failed'))
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('key b failed'));
    const fb = await cleanupStuckDeletingBatchOp(fbDeps as never, 5, 100);
    expect(fb).toEqual({ scanned: 2, deleted: 1, failedIds: [BLOB_B.id] });
    expect(fbDeps.blobsRepo.deleteDeletingByIds).toHaveBeenCalledWith([BLOB_A.id]);
    expect(fbDeps.logger.warn).toHaveBeenCalled();
  });

  it('collectDeletionCandidates разделяет CAS blobId и дедуплицированные legacy-ключи по файлам/версиям/производным', () => {
    const res = collectDeletionCandidates(
      [
        {
          key: 'files/blobs/aa/aa/a',
          blobId: BLOB_A.id,
          size: 100,
          versions: [
            { key: 'files/blobs/aa/aa/a', blobId: BLOB_A.id, size: 100 },
            { key: 'files/legacy-v1', blobId: null, size: 50 },
          ],
        },
        {
          key: 'files/legacy-root',
          blobId: null,
          size: 300,
          versions: [{ key: 'files/legacy-root', blobId: null, size: 300 }],
        },
      ],
      [
        { key: 'files/blobs/bb/bb/b', blobId: BLOB_B.id, size: 200 },
        { key: 'files/legacy-deriv', blobId: null, size: 40 },
        { key: null, blobId: null, size: 0 },
      ],
    );

    expect([...res.candidateBlobIds].sort()).toEqual([BLOB_A.id, BLOB_B.id].sort());
    expect(Object.fromEntries(res.legacyKeySizes)).toEqual({
      'files/legacy-v1': 50,
      'files/legacy-root': 300,
      'files/legacy-deriv': 40,
    });
  });
});
