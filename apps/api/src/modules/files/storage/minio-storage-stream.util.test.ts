import { PassThrough, Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';

import { EMPTY_CONTENT_SHA256 } from './blob-key.util.js';
import { MinioStorageDriver } from './minio-storage.driver.js';
import {
  assertRemoveObjectsSucceeded,
  SILO_MULTIPART_PART_SIZE,
} from './minio-storage-stream.util.js';

/** Создаёт драйвер с подменённым стабом `Minio.Client` для unit-тестов. */
function driverWith(client: unknown): MinioStorageDriver {
  const driver = new MinioStorageDriver({
    endpoint: 'storage.invalid',
    port: 9000,
    useSSL: false,
    bucket: 'files',
    accessKey: 'test',
    secretKey: 'test-secret',
    staleUploadAgeHours: 24,
    staleUploadIntervalHours: 24,
  });
  (driver as unknown as { client: unknown }).client = client;
  return driver;
}

/** Unit-тесты надёжности потоков, partSize, copyObject и removeObjects в MinioStorageDriver (#1504). */
describe('MinioStorageDriver & minio-storage-stream.util (#1504)', () => {
  it('конструирует Minio.Client с partSize = 5 МиБ (без скрытой буферизации 64 МиБ)', () => {
    const driver = new MinioStorageDriver({
      endpoint: 'storage.invalid',
      port: 9000,
      useSSL: false,
      bucket: 'files',
      accessKey: 'test',
      secretKey: 'test-secret',
      staleUploadAgeHours: 24,
      staleUploadIntervalHours: 24,
    });
    const client = (driver as unknown as { client: { partSize: number } }).client;
    expect(client.partSize).toBe(SILO_MULTIPART_PART_SIZE);
    expect(client.partSize).toBe(5 * 1024 * 1024);
  });

  it('overflow при схеме minio uploadStream (body.pipe(chunkier).on("error")) не даёт uncaughtException и не зависает', async () => {
    const uncaught: unknown[] = [];
    const onUncaught = (err: unknown) => uncaught.push(err);
    process.on('uncaughtException', onUncaught);
    try {
      const driver = driverWith({
        putObject: (_b: string, _k: string, body: Readable) =>
          new Promise((resolve, reject) => {
            // Точная имитация minio@8 uploadStream: listener 'error' вешается на chunkier, НЕ на body.
            const chunkier = new PassThrough();
            body.pipe(chunkier).on('error', reject);
            chunkier.on('end', () => resolve({ etag: '"never"' }));
            chunkier.resume();
          }),
        removeIncompleteUpload: vi.fn(async () => true),
        removeObjects: vi.fn(async () => []),
      });

      const source = Readable.from([Buffer.alloc(16), Buffer.alloc(16)]);
      await expect(
        driver.putWithHash('files/staging/over', 10, 'application/octet-stream', source),
      ).rejects.toMatchObject({ code: 'FILE_SIZE_MISMATCH' });
      expect(uncaught).toEqual([]);
    } finally {
      process.off('uncaughtException', onUncaught);
    }
  });

  it('size === 0 с непустым потоком отклоняется с FILE_SIZE_MISMATCH ДО вызова putObject', async () => {
    const putObject = vi.fn();
    const driver = driverWith({
      putObject,
      removeIncompleteUpload: vi.fn(async () => true),
      removeObjects: vi.fn(async () => []),
    });

    await expect(
      driver.putWithHash(
        'files/staging/zero-lies',
        0,
        'application/octet-stream',
        Readable.from([Buffer.from('extra')]),
      ),
    ).rejects.toMatchObject({ code: 'FILE_SIZE_MISMATCH' });
    expect(putObject).not.toHaveBeenCalled();

    // Истинный 0-байтовый поток кладёт Buffer.alloc(0) и возвращает EMPTY_CONTENT_SHA256.
    putObject.mockResolvedValueOnce({ etag: '"zero"' });
    const ok = await driver.putWithHash(
      'files/staging/zero-ok',
      0,
      'application/octet-stream',
      Readable.from([]),
    );
    expect(ok).toEqual({ etag: '"zero"', bytes: 0, sha256: EMPTY_CONTENT_SHA256 });
    expect(Buffer.isBuffer(putObject.mock.calls[0]?.[2])).toBe(true);
  });

  it('обрыв входного потока (error / преждевременный close) не вешает putObject и бросает FILE_SIZE_MISMATCH', async () => {
    const driver = driverWith({
      putObject: (_b: string, _k: string, body: Readable) =>
        new Promise((resolve, reject) => {
          const sink = new PassThrough();
          body.pipe(sink).on('error', reject);
          sink.on('end', () => resolve({ etag: '"partial"' }));
          sink.resume();
        }),
      removeIncompleteUpload: vi.fn(async () => true),
      removeObjects: vi.fn(async () => []),
    });

    const broken = new PassThrough();
    queueMicrotask(() => {
      broken.write(Buffer.from('abc'));
      broken.destroy(new Error('ECONNRESET'));
    });
    await expect(
      driver.putWithHash('files/staging/err', 100, 'application/octet-stream', broken),
    ).rejects.toMatchObject({ code: 'FILE_SIZE_MISMATCH' });
  });

  it('put принимает Buffer напрямую без обёртки Readable и проверяет его длину', async () => {
    const putObject = vi.fn<(...args: unknown[]) => Promise<{ etag: string }>>(async () => ({
      etag: '"buf"',
    }));
    const driver = driverWith({ putObject });
    const buf = Buffer.from('hello-cas');

    const res = await driver.put(
      'files/blobs/aa/bb/h-1',
      buf.length,
      'application/octet-stream',
      buf,
    );
    expect(res).toEqual({ etag: '"buf"', bytes: buf.length });
    expect(putObject.mock.calls[0]?.[2]).toBe(buf);

    await expect(
      driver.put('files/blobs/aa/bb/h-1', buf.length + 1, 'application/octet-stream', buf),
    ).rejects.toMatchObject({ code: 'FILE_SIZE_MISMATCH' });
  });

  it('copy передаёт сырой путь без двойного URL-экранирования для ключей с пробелами и кириллицей', async () => {
    const copyObject = vi.fn(async () => ({ etag: '"cp"' }));
    const driver = driverWith({ copyObject });
    await driver.copy('files/Чертёж АС (1).pdf', 'files/blobs/aa/bb/h-1');
    expect(copyObject).toHaveBeenCalledWith(
      'files',
      'files/blobs/aa/bb/h-1',
      '/files/files/Чертёж АС (1).pdf',
    );
  });

  it('remove бросает ошибку при частичном отказе S3 DeleteObjects (обе формы) и игнорирует NoSuchKey', async () => {
    const driver = driverWith({
      removeObjects: vi
        .fn()
        .mockResolvedValueOnce([{ Code: 'NoSuchKey', Key: 'files/gone' }])
        .mockResolvedValueOnce([{ Code: 'AccessDenied', Key: 'files/locked', Message: 'Denied' }])
        .mockResolvedValueOnce([{ Error: { Code: 'SlowDown', Key: 'files/busy' } }]),
    });

    await expect(driver.remove(['files/gone'])).resolves.toBeUndefined();
    await expect(driver.remove(['files/locked'])).rejects.toThrow('files/locked:AccessDenied');
    await expect(driver.remove(['files/busy'])).rejects.toThrow('files/busy:SlowDown');
    expect(() => assertRemoveObjectsSucceeded([])).not.toThrow();
  });

  it('для size <= 5 MiB (readAsBuffer) обрыв источника вызывает counter.destroy(err) и НЕ запускает HTTP PUT в SILO', async () => {
    const uploaded = vi.fn();
    const driver = driverWith({
      putObject: (_b: string, _k: string, body: Readable) =>
        new Promise((resolve, reject) => {
          // Имитация minio@8 readAsBuffer(body) → uploadBuffer
          const chunks: Buffer[] = [];
          body.on('data', (c: Buffer) => chunks.push(c));
          body.on('error', reject);
          body.on('end', () => {
            uploaded(Buffer.concat(chunks));
            resolve({ etag: '"orphan"' });
          });
        }),
      removeIncompleteUpload: vi.fn(async () => true),
      removeObjects: vi.fn(async () => []),
    });

    const broken = new PassThrough();
    queueMicrotask(() => {
      broken.write(Buffer.alloc(1024));
      broken.destroy(new Error('ECONNRESET'));
    });

    await expect(
      driver.putWithHash(
        'files/staging/small-err',
        4 * 1024 * 1024,
        'application/octet-stream',
        broken,
      ),
    ).rejects.toMatchObject({ code: 'FILE_SIZE_MISMATCH' });
    await new Promise((r) => setTimeout(r, 20));
    expect(uploaded).not.toHaveBeenCalled();
  });

  it('для size > 5 MiB при раннем обрыве до pipe(chunkier) фоновый uploadStream завершается и запускает пост-комплишн уборку', async () => {
    const removeObjects = vi.fn(async () => []);
    const removeIncompleteUpload = vi.fn(async () => true);
    let bgSettled = false;

    const driver = driverWith({
      putObject: async (_b: string, _k: string, body: Readable) => {
        // Имитация асинхронных findUploadId + initiateNewMultipartUpload до body.pipe(chunkier)
        await new Promise((r) => setTimeout(r, 25));
        await new Promise<void>((resolve, reject) => {
          const chunkier = new PassThrough();
          body.pipe(chunkier).on('error', reject);
          chunkier.on('end', resolve);
          chunkier.resume();
        });
        bgSettled = true;
        return { etag: '"late"' };
      },
      removeIncompleteUpload,
      removeObjects,
    });

    const broken = new PassThrough();
    queueMicrotask(() => {
      broken.write(Buffer.alloc(128));
      broken.destroy(new Error('ECONNRESET'));
    });

    await expect(
      driver.putWithHash(
        'files/staging/late-mp',
        SILO_MULTIPART_PART_SIZE + 1024,
        'application/octet-stream',
        broken,
      ),
    ).rejects.toMatchObject({ code: 'FILE_SIZE_MISMATCH' });

    await new Promise((r) => setTimeout(r, 60));
    expect(bgSettled).toBe(true);
    // Уборка вызвана и первично в catch, и повторно после позднего завершения фонового uploadStream.
    expect(removeObjects.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(removeIncompleteUpload.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});
