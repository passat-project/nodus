import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CAS_STORAGE_CONTENT_TYPE,
  ContentBlobService,
  INLINE_CAS_BUDGET_BYTES,
  INLINE_CAS_THRESHOLD_BYTES,
} from './content-blob.service.js';
import { EMPTY_CONTENT_SHA256 } from './blob-key.util.js';
import { BlobVanishedRetryError, type FileBlobRow } from './file-blobs.repository.js';

function sha(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function makeBlob(buf: Buffer, id = '00000000-0000-4000-8000-0000000000b1'): FileBlobRow {
  const hash = sha(buf);
  return {
    id,
    bucket: 'nodus-files',
    sha256: hash,
    storageKey: `files/blobs/${hash.slice(0, 2)}/${hash.slice(2, 4)}/${hash}-${id}`,
    size: buf.length,
    state: 'active',
  };
}

describe('ContentBlobService (#1504)', () => {
  const tx = { marker: 'tx' };
  const driver = {
    put: vi.fn(),
    putWithHash: vi.fn(),
    copy: vi.fn(),
    remove: vi.fn(),
  };
  const blobsRepo = {
    findActiveBySha256: vi.fn(),
    lockActiveBySha256InTx: vi.fn(),
    ensureActiveInTx: vi.fn(),
    deleteDeletingByIds: vi.fn(),
    findStuckDeleting: vi.fn(),
  };
  const txRunner = { run: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)) };
  const logger = { setContext: vi.fn(), info: vi.fn(), warn: vi.fn() };
  let service: ContentBlobService;

  beforeEach(() => {
    vi.clearAllMocks();
    driver.put.mockResolvedValue({ etag: 'e', bytes: 0 });
    driver.copy.mockResolvedValue({ etag: 'ec' });
    driver.remove.mockResolvedValue(undefined);
    blobsRepo.findActiveBySha256.mockResolvedValue(null);
    blobsRepo.lockActiveBySha256InTx.mockResolvedValue(null);
    blobsRepo.deleteDeletingByIds.mockResolvedValue(1);
    service = new ContentBlobService(
      driver as never,
      blobsRepo as never,
      txRunner as never,
      { bucket: 'nodus-files' } as never,
      logger as never,
    );
  });

  it('inline-дубликат (≤ 4 МиБ): 0 обращений к SILO, атомарная привязка в одной tx', async () => {
    const body = Buffer.from('same-drawing-bytes');
    const existing = makeBlob(body);
    blobsRepo.lockActiveBySha256InTx.mockResolvedValue(existing);

    const linked = await service.storeStream(
      body.length,
      Readable.from([body]),
      async (t, blob) => {
        expect(t).toBe(tx);
        expect(blob).toEqual(existing);
        return 'file-id-2';
      },
    );

    expect(linked).toBe('file-id-2');
    expect(driver.put).not.toHaveBeenCalled();
    expect(driver.putWithHash).not.toHaveBeenCalled();
    expect(driver.copy).not.toHaveBeenCalled();
    expect(service.getInFlightInlineBytes()).toBe(0);
  });

  it('пустой файл (0 байт): использует EMPTY_CONTENT_SHA256 и не падает', async () => {
    const empty = Buffer.alloc(0);
    blobsRepo.ensureActiveInTx.mockImplementation(async (_t, input) => {
      expect(input.sha256).toBe(EMPTY_CONTENT_SHA256);
      return {
        blob: {
          id: input.candidate.id,
          bucket: input.bucket,
          sha256: input.sha256,
          storageKey: input.candidate.storageKey,
          size: 0,
          state: 'active',
        },
        usedCandidate: true,
      };
    });

    const out = await service.storeStream(
      0,
      Readable.from([empty]),
      async (_t, blob) => blob.sha256,
    );
    expect(out).toBe(EMPTY_CONTENT_SHA256);
    expect(driver.put).toHaveBeenCalledWith(
      expect.stringContaining(EMPTY_CONTENT_SHA256),
      0,
      CAS_STORAGE_CONTENT_TYPE,
      expect.anything(),
    );
  });

  it('inline overflow (> size) и underflow (< size): бросают FILE_SIZE_MISMATCH и освобождают RAM-бюджет', async () => {
    let resumed = false;
    const bigStream = Readable.from([Buffer.alloc(32), Buffer.alloc(32)]);
    const origResume = bigStream.resume.bind(bigStream);
    bigStream.resume = () => {
      resumed = true;
      return origResume();
    };

    await expect(service.storeStream(16, bigStream, async () => 'ok')).rejects.toMatchObject({
      code: 'FILE_SIZE_MISMATCH',
    });
    expect(resumed).toBe(true);
    expect(service.getInFlightInlineBytes()).toBe(0);

    await expect(
      service.storeStream(50, Readable.from([Buffer.alloc(10)]), async () => 'ok'),
    ).rejects.toMatchObject({ code: 'FILE_SIZE_MISMATCH' });
    expect(service.getInFlightInlineBytes()).toBe(0);
    expect(driver.put).not.toHaveBeenCalled();
  });

  it('компенсация F1: при откате БД или проигрыше гонки ON CONFLICT удаляет лишний ключ SILO', async () => {
    const body = Buffer.from('race-payload');
    blobsRepo.ensureActiveInTx.mockImplementationOnce(() =>
      Promise.resolve({
        blob: makeBlob(body, '00000000-0000-4000-8000-000000000099'),
        usedCandidate: false,
      }),
    );

    await service.storeStream(body.length, Readable.from([body]), async () => 'ok');
    // Проиграли гонку — наш candidateKey должен быть удалён.
    expect(driver.remove).toHaveBeenCalledTimes(1);
    const loserKey = driver.put.mock.calls[0]?.[0];
    expect(driver.remove).toHaveBeenCalledWith([loserKey]);

    // Сбой БД в persistLinkInTx — кандидат также удаляется компенсацией.
    driver.remove.mockClear();
    blobsRepo.ensureActiveInTx.mockImplementationOnce(async (_t, input) => ({
      blob: {
        id: input.candidate.id,
        bucket: input.bucket,
        sha256: input.sha256,
        storageKey: input.candidate.storageKey,
        size: input.size,
        state: 'active',
      },
      usedCandidate: true,
    }));

    await expect(
      service.storeStream(body.length, Readable.from([body]), async () => {
        throw new Error('DB constraint failure');
      }),
    ).rejects.toThrow('DB constraint failure');
    expect(driver.remove).toHaveBeenCalledTimes(1);
  });

  it('крупный файл (> 4 МиБ): staging → fast-path дубль без CopyObject и обязательная уборка staging в finally', async () => {
    const largeSize = INLINE_CAS_THRESHOLD_BYTES + 1024;
    const hash = 'b'.repeat(64);
    const existing: FileBlobRow = {
      id: '00000000-0000-4000-8000-0000000000b2',
      bucket: 'nodus-files',
      sha256: hash,
      storageKey: `files/blobs/bb/bb/${hash}-existing`,
      size: largeSize,
      state: 'active',
    };
    driver.putWithHash.mockResolvedValue({ etag: 'e', bytes: largeSize, sha256: hash });
    blobsRepo.lockActiveBySha256InTx.mockResolvedValue(existing);

    const res = await service.storeStream(
      largeSize,
      Readable.from([]),
      async (_t, blob) => blob.id,
    );

    expect(res).toBe(existing.id);
    expect(driver.putWithHash).toHaveBeenCalledTimes(1);
    expect(driver.copy).not.toHaveBeenCalled();
    const stagingKey = driver.putWithHash.mock.calls[0]?.[0];
    expect(stagingKey).toMatch(/^files\/staging\//);
    expect(driver.remove).toHaveBeenCalledWith([stagingKey]);
  });

  it('исчерпание глобального RAM-бюджета (64 МиБ) уводит новую мелкую загрузку на потоковый staging-путь', async () => {
    const hash = 'c'.repeat(64);
    // Имитируем занятый inline-бюджет процесса (64 МиБ).
    (service as unknown as { inFlightInlineBytes: number }).inFlightInlineBytes =
      INLINE_CAS_BUDGET_BYTES;
    driver.putWithHash.mockResolvedValue({ etag: 'e', bytes: 100, sha256: hash });
    blobsRepo.ensureActiveInTx.mockImplementationOnce(async (_t, input) => ({
      blob: {
        id: input.candidate.id,
        bucket: input.bucket,
        sha256: input.sha256,
        storageKey: input.candidate.storageKey,
        size: 100,
        state: 'active',
      },
      usedCandidate: true,
    }));

    await service.storeStream(100, Readable.from([Buffer.alloc(100)]), async () => 'ok');

    expect(driver.putWithHash).toHaveBeenCalledTimes(1);
    expect(driver.copy).toHaveBeenCalledTimes(1);
    expect(driver.put).not.toHaveBeenCalled();
  });

  it('finalizeDeletingBlobs при сбое SILO работает fail-soft и НЕ удаляет строки deleting из БД', async () => {
    driver.remove.mockRejectedValueOnce(new Error('SILO unreachable'));
    const res = await service.finalizeDeletingBlobs(
      [{ id: 'b1', storageKey: 'files/blobs/aa/bb/h-b1', size: 100 }],
      [],
    );
    expect(res).toEqual({ deletedBlobs: 0, failed: true });
    expect(blobsRepo.deleteDeletingByIds).not.toHaveBeenCalled();
  });

  it('cleanupStuckDeletingBatch при ошибке батча переходит на поштучное удаление и снимает только удалённые id', async () => {
    blobsRepo.findStuckDeleting.mockResolvedValue([
      { id: 'b1', storageKey: 'files/blobs/aa/bb/h-b1', size: 10 },
      { id: 'b2', storageKey: 'files/blobs/aa/bb/h-b2', size: 20 },
    ]);
    driver.remove
      .mockRejectedValueOnce(new Error('batch failed'))
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('key2 locked'));
    blobsRepo.deleteDeletingByIds.mockResolvedValue(1);

    const out = await service.cleanupStuckDeletingBatch(5, 100);
    expect(out).toEqual({ scanned: 2, deleted: 1, failedIds: ['b2'] });
    expect(blobsRepo.deleteDeletingByIds).toHaveBeenCalledWith(['b1']);
  });

  it('повторяет попытку при BlobVanishedRetryError в inline-ветке', async () => {
    const body = Buffer.from('retry-me');
    blobsRepo.ensureActiveInTx
      .mockRejectedValueOnce(new BlobVanishedRetryError(sha(body)))
      .mockImplementationOnce(async (_t, input) => ({
        blob: {
          id: input.candidate.id,
          bucket: input.bucket,
          sha256: input.sha256,
          storageKey: input.candidate.storageKey,
          size: input.size,
          state: 'active',
        },
        usedCandidate: true,
      }));

    const out = await service.storeStream(body.length, Readable.from([body]), async () => 'done');
    expect(out).toBe('done');
    expect(driver.put).toHaveBeenCalledTimes(2);
    expect(driver.remove).toHaveBeenCalledTimes(1);
  });
});
