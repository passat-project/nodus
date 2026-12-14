import { describe, expect, it, vi } from 'vitest';

import { BlobVanishedRetryError, FileBlobsRepository } from './file-blobs.repository.js';

const SHA = 'a'.repeat(64);
const BLOB_ID = '00000000-0000-4000-8000-0000000000b1';
const WINNER_ID = '00000000-0000-4000-8000-0000000000b2';

describe('FileBlobsRepository (#1504)', () => {
  it('ensureActiveInTx без candidate (fast-path) лочит active-блоб или бросает BlobVanishedRetryError', async () => {
    const repo = new FileBlobsRepository({} as never);
    const tx = {
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([
          {
            id: BLOB_ID,
            bucket: 'nodus-files',
            sha256: SHA,
            storage_key: `files/blobs/aa/aa/${SHA}-${BLOB_ID}`,
            size: 123n,
            state: 'active',
          },
        ])
        .mockResolvedValueOnce([]),
    };

    const ok = await repo.ensureActiveInTx(tx as never, {
      bucket: 'nodus-files',
      sha256: SHA,
      size: 123,
      candidate: null,
    });
    expect(ok.usedCandidate).toBe(false);
    expect(ok.blob).toMatchObject({ id: BLOB_ID, size: 123, state: 'active' });

    await expect(
      repo.ensureActiveInTx(tx as never, {
        bucket: 'nodus-files',
        sha256: SHA,
        size: 123,
        candidate: null,
      }),
    ).rejects.toBeInstanceOf(BlobVanishedRetryError);
  });

  it('ensureActiveInTx с candidate: возвращает usedCandidate=true при вставке и false при проигрыше гонки', async () => {
    const repo = new FileBlobsRepository({} as never);
    const tx = {
      $queryRaw: vi
        .fn()
        // 1. Успешный INSERT RETURNING
        .mockResolvedValueOnce([
          {
            id: BLOB_ID,
            bucket: 'nodus-files',
            sha256: SHA,
            storage_key: `files/blobs/aa/aa/${SHA}-${BLOB_ID}`,
            size: 50n,
            state: 'active',
          },
        ])
        // 2. ON CONFLICT DO NOTHING → [] → SELECT FOR UPDATE победителя
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          {
            id: WINNER_ID,
            bucket: 'nodus-files',
            sha256: SHA,
            storage_key: `files/blobs/aa/aa/${SHA}-${WINNER_ID}`,
            size: 50n,
            state: 'active',
          },
        ]),
    };

    const first = await repo.ensureActiveInTx(tx as never, {
      bucket: 'nodus-files',
      sha256: SHA,
      size: 50,
      candidate: { id: BLOB_ID, storageKey: `files/blobs/aa/aa/${SHA}-${BLOB_ID}` },
    });
    expect(first.usedCandidate).toBe(true);
    expect(first.blob.id).toBe(BLOB_ID);

    const second = await repo.ensureActiveInTx(tx as never, {
      bucket: 'nodus-files',
      sha256: SHA,
      size: 50,
      candidate: { id: BLOB_ID, storageKey: `files/blobs/aa/aa/${SHA}-${BLOB_ID}` },
    });
    expect(second.usedCandidate).toBe(false);
    expect(second.blob.id).toBe(WINNER_ID);
  });

  it('markOrphanedBlobsDeletingInTx дедуплицирует и сортирует кандидатов и возвращает только переведённые в deleting', async () => {
    const repo = new FileBlobsRepository({} as never);
    const tx = {
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([{ id: BLOB_ID }, { id: WINNER_ID }])
        .mockResolvedValueOnce([
          { id: BLOB_ID, storage_key: `files/blobs/aa/aa/${SHA}-${BLOB_ID}`, size: 4096n },
        ]),
    };

    expect(await repo.markOrphanedBlobsDeletingInTx(tx as never, [])).toEqual([]);
    const res = await repo.markOrphanedBlobsDeletingInTx(tx as never, [
      WINNER_ID,
      BLOB_ID,
      BLOB_ID,
    ]);
    expect(res).toEqual([
      { id: BLOB_ID, storageKey: `files/blobs/aa/aa/${SHA}-${BLOB_ID}`, size: 4096 },
    ]);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
  });

  it('deleteDeletingByIds не делает запросов на пустом списке и удаляет строго по id', async () => {
    const prisma = { $executeRaw: vi.fn().mockResolvedValue(2) };
    const repo = new FileBlobsRepository(prisma as never);
    expect(await repo.deleteDeletingByIds([])).toBe(0);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();

    expect(await repo.deleteDeletingByIds([BLOB_ID, BLOB_ID, WINNER_ID])).toBe(2);
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it('sumBytesWithoutVisibleRefsInTx с must-be-fresh isConfidentialRootIds засчитывает только блобы со скрытыми ссылками', async () => {
    const repo = new FileBlobsRepository({} as never);
    const tx = {
      $queryRaw: vi.fn().mockResolvedValueOnce([
        // BLOB_ID удерживается ТОЛЬКО конфиденциальным корнем (например, дочерней миниатюрой derived_from)
        { blob_id: BLOB_ID, size: 4096n, root_id: 'root-secret' },
        // WINNER_ID удерживается и конфиденциальным, и открытым файлом → 0 extraBytes
        { blob_id: WINNER_ID, size: 8192n, root_id: 'root-secret' },
        { blob_id: WINNER_ID, size: 8192n, root_id: 'root-public' },
      ]),
    };

    const extra = await repo.sumBytesWithoutVisibleRefsInTx(
      tx as never,
      [BLOB_ID, WINNER_ID],
      async (roots) => new Set(roots.filter((id) => id === 'root-secret')),
    );
    expect(extra).toBe(4096);
  });
});
