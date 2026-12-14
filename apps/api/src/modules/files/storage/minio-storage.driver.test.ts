import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';

import { EMPTY_CONTENT_SHA256 } from './blob-key.util.js';
import { MinioStorageDriver } from './minio-storage.driver.js';

/**
 * Уборка брошенных multipart-загрузок (#715): драйвер перечисляет
 * незавершённые загрузки бакета (ключ, uploadId, дата инициации, байты) и
 * отменяет конкретную загрузку по uploadId. Тесты — на стабе клиента:
 * контракт уборки, а не сеть (живой S3 — в интеграционном наборе).
 */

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
  // Клиент создаётся в конструкторе из конфига (Minio.Client) — в тесте
  // подменяем его стабом: проверяем контракт уборки, а не сеть.
  (driver as unknown as { client: unknown }).client = client;
  return driver;
}

/** Утилита чтения потока до конца в стабе `putObject`. */
async function drainStream(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
  }
  return Buffer.concat(chunks);
}

describe('MinioStorageDriver: сбой загрузки и разделение ошибок (F2)', () => {
  it('при ошибке S3 (Access Denied) отменяет multipart, чистит ключ и НЕ маскирует ошибку под FILE_SIZE_MISMATCH', async () => {
    const calls: string[] = [];
    const driver = driverWith({
      putObject: () => {
        calls.push('putObject');
        return Promise.reject(new Error('Access Denied'));
      },
      removeIncompleteUpload: (bucket: string, key: string) => {
        calls.push(`abort:${bucket}:${key}`);
        return Promise.resolve(true);
      },
      removeObjects: (bucket: string, keys: string[]) => {
        calls.push(`remove:${bucket}:${keys.join(',')}`);
        return Promise.resolve();
      },
    });

    await expect(
      driver.put('files/abc', 1024, 'application/pdf', Readable.from([Buffer.alloc(1024)])),
    ).rejects.toThrow('Access Denied');

    expect(calls).toEqual(['putObject', 'abort:files:files/abc', 'remove:files:files/abc']);
  });

  it('сбой уборки не подменяет исходную ошибку загрузки S3', async () => {
    const driver = driverWith({
      putObject: () => Promise.reject(new Error('boom')),
      removeIncompleteUpload: () => Promise.reject(new Error('abort failed')),
      removeObjects: () => Promise.resolve(),
    });

    await expect(
      driver.put('files/abc', 1024, 'application/pdf', Readable.from([Buffer.alloc(1024)])),
    ).rejects.toThrow('boom');
  });

  it('при фактическом недоливе потока бросает FILE_SIZE_MISMATCH и удаляет объект', async () => {
    const removed: string[] = [];
    const driver = driverWith({
      putObject: async (_b: string, _k: string, stream: Readable) => {
        await drainStream(stream);
        return { etag: 'e1' };
      },
      removeIncompleteUpload: () => Promise.resolve(true),
      removeObjects: (_b: string, keys: string[]) => {
        removed.push(...keys);
        return Promise.resolve();
      },
    });

    await expect(
      driver.put('files/short', 100, 'application/octet-stream', Readable.from([Buffer.alloc(40)])),
    ).rejects.toMatchObject({ code: 'FILE_SIZE_MISMATCH' });
    expect(removed).toEqual(['files/short']);
  });

  it('при переполнении потока (> declared size) дренирует источник и бросает FILE_SIZE_MISMATCH', async () => {
    const driver = driverWith({
      putObject: async (_b: string, _k: string, stream: Readable) => {
        await drainStream(stream);
        return { etag: 'e2' };
      },
      removeIncompleteUpload: () => Promise.resolve(true),
      removeObjects: () => Promise.resolve(),
    });

    await expect(
      driver.put('files/over', 10, 'application/octet-stream', Readable.from([Buffer.alloc(32)])),
    ).rejects.toMatchObject({ code: 'FILE_SIZE_MISMATCH' });
  });
});

describe('MinioStorageDriver: putWithHash и copy (#1504)', () => {
  it('putWithHash потоково вычисляет точный SHA-256 без искажения байтов', async () => {
    const payload = Buffer.from('nodus-cas-stream-payload-2026');
    const expectedSha = createHash('sha256').update(payload).digest('hex');
    let received: Buffer = Buffer.alloc(0);

    const driver = driverWith({
      putObject: async (_b: string, _k: string, stream: Readable) => {
        received = await drainStream(stream);
        return { etag: '"abc"' };
      },
    });

    const res = await driver.putWithHash(
      'files/staging/u1',
      payload.length,
      'application/octet-stream',
      Readable.from([payload.subarray(0, 10), payload.subarray(10)]),
    );

    expect(received.equals(payload)).toBe(true);
    expect(res).toEqual({ etag: '"abc"', bytes: payload.length, sha256: expectedSha });
  });

  it('putWithHash для пустого файла (0 байт) возвращает EMPTY_CONTENT_SHA256', async () => {
    const driver = driverWith({
      putObject: async (_b: string, _k: string, body: Readable | Buffer) => {
        if (!Buffer.isBuffer(body)) await drainStream(body);
        return { etag: '"empty"' };
      },
    });

    const res = await driver.putWithHash(
      'files/staging/empty',
      0,
      'application/octet-stream',
      Readable.from([]),
    );
    expect(res).toEqual({ etag: '"empty"', bytes: 0, sha256: EMPTY_CONTENT_SHA256 });
  });

  it('copy вызывает серверный copyObject с ведущим /<bucket>/<sourceKey> и читает etag/Etag', async () => {
    const copyObject = vi
      .fn()
      .mockResolvedValueOnce({ etag: '"v1-etag"' })
      .mockResolvedValueOnce({ Etag: '"v2-etag"' });
    const driver = driverWith({ copyObject });

    const r1 = await driver.copy('files/staging/u1', 'files/blobs/aa/bb/hash-1');
    const r2 = await driver.copy('files/staging/u2', 'files/blobs/cc/dd/hash-2');

    expect(copyObject).toHaveBeenNthCalledWith(
      1,
      'files',
      'files/blobs/aa/bb/hash-1',
      '/files/files/staging/u1',
    );
    expect(r1).toEqual({ etag: '"v1-etag"' });
    expect(r2).toEqual({ etag: '"v2-etag"' });
  });
});

/** Object-mode поток minio-js: SDK отдаёт async-iterable с `initiated`. */
function uploadStream(items: unknown[]): Readable {
  return Readable.from(items, { objectMode: true });
}

describe('MinioStorageDriver: периодическая уборка (#715)', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it('перечисляет незавершённые загрузки: ключ, uploadId, дата инициации, байты', async () => {
    const initiated = new Date('2026-11-10T03:00:00.000Z');
    const bucketArgs: unknown[] = [];
    const driver = driverWith({
      listIncompleteUploads: (bucket: string, prefix: string, recursive: boolean) => {
        bucketArgs.push(bucket, prefix, recursive);
        return uploadStream([
          { key: 'files/a', uploadId: 'u-1', size: 1024, initiated },
          { key: 'files/b', uploadId: 'u-2', size: 2048, initiated: 'not-a-date' },
          { prefix: 'общий/' },
        ]);
      },
    });

    const uploads = await driver.listIncompleteUploads();

    expect(bucketArgs).toEqual(['files', '', true]);
    expect(uploads).toEqual([
      { key: 'files/a', uploadId: 'u-1', initiatedAt: initiated, bytes: 1024 },
      // Дата не пришла (или битая) — возраст не доказан, загрузку не тронут.
      { key: 'files/b', uploadId: 'u-2', initiatedAt: null, bytes: 2048 },
    ]);
  });

  it('отменяет конкретную загрузку по uploadId (не поиском по ключу)', async () => {
    const calls: unknown[][] = [];
    const driver = driverWith({
      abortMultipartUpload: (...args: unknown[]) => {
        calls.push(args);
        return Promise.resolve();
      },
    });

    await driver.abortIncompleteUpload('files/a', 'u-1');

    expect(calls).toEqual([['files', 'files/a', 'u-1']]);
  });

  it('ошибка отмены пробрасывается — sweeper считает failed и повторяет проходом', async () => {
    const driver = driverWith({
      abortMultipartUpload: () => Promise.reject(new Error('S3 down')),
    });

    await expect(driver.abortIncompleteUpload('files/a', 'u-1')).rejects.toThrow('S3 down');
  });
});

describe('MinioStorageDriver: чтение среза (#1005, перемотка видео)', () => {
  it('без диапазона — весь объект', async () => {
    const getObject = vi.fn(() => Promise.resolve(Readable.from(['x'])));
    const getPartialObject = vi.fn();
    const driver = driverWith({ getObject, getPartialObject });

    await driver.get('files/a');

    expect(getObject).toHaveBeenCalledWith('files', 'files/a');
    expect(getPartialObject).not.toHaveBeenCalled();
  });

  it('с диапазоном — offset/length S3 (конец включительно → length = end−start+1)', async () => {
    const getObject = vi.fn();
    const getPartialObject = vi.fn(() => Promise.resolve(Readable.from(['x'])));
    const driver = driverWith({ getObject, getPartialObject });

    await driver.get('files/a', { start: 10, end: 19 });

    expect(getPartialObject).toHaveBeenCalledWith('files', 'files/a', 10, 10);
    expect(getObject).not.toHaveBeenCalled();
  });
});
