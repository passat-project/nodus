import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';

import { cloneFileObjects, type FileCloneDeps } from './file-storage-clone.helper.js';
import { FileStorageProvider } from './file-storage.provider.js';

/** Создаёт тестовую строку `FileObjectRow`. */
function makeFile(
  overrides: Partial<{
    id: string;
    blobId: string | null;
    derivedFrom: string | null;
    scanStatus: string;
    name: string;
    mime: string;
    size: number;
  }> = {},
) {
  return {
    id: overrides.id ?? 'f-1',
    ownerId: 'owner-old',
    bucket: 'nodus',
    key: 'files/blobs/aa/bb/hash-1',
    blobId: 'blobId' in overrides ? overrides.blobId! : 'blob-1',
    version: 1,
    name: overrides.name ?? 'doc.pdf',
    mime: overrides.mime ?? 'application/pdf',
    size: overrides.size ?? 1024,
    scanStatus: overrides.scanStatus ?? 'clean',
    derivedFrom: overrides.derivedFrom ?? null,
    createdAt: new Date(),
  };
}

describe('cloneFileObjects — изоляция FileObject при пересылке в секретные чаты (#2006)', () => {
  it('клонирует CAS-файл и его миниатюру без S3 I/O с перепривязкой derivedFrom', async () => {
    const createWithVersion = vi.fn(async (row) => row);
    const lockActiveByIdInTx = vi.fn(async (_tx, blobId: string) => ({
      id: blobId,
      bucket: 'nodus',
      sha256: 'a'.repeat(64),
      storageKey: `files/blobs/${blobId}`,
      size: 1024,
      state: 'active' as const,
    }));
    const deps: FileCloneDeps = {
      repository: {
        findByIds: vi.fn(async () => [
          makeFile({
            id: 'thumb-1',
            blobId: 'blob-thumb',
            derivedFrom: 'img-1',
            name: 't.webp',
            mime: 'image/webp',
            size: 200,
          }),
          makeFile({
            id: 'img-1',
            blobId: 'blob-img',
            derivedFrom: null,
            name: 'photo.png',
            mime: 'image/png',
            size: 2048,
          }),
        ]),
        createWithVersion: createWithVersion as never,
      },
      blobsRepo: { lockActiveByIdInTx },
      txRunner: { run: async (fn) => fn({} as never) },
      get: vi.fn(),
      save: vi.fn(),
      remove: vi.fn(async () => undefined),
    };

    const map = await cloneFileObjects(deps, ['thumb-1', 'img-1', 'img-1'], 'owner-new');

    expect(map.size).toBe(2);
    expect(deps.get).not.toHaveBeenCalled();
    expect(deps.save).not.toHaveBeenCalled();
    // Оригинал клонируется раньше миниатюры, а derivedFrom миниатюры указывает на клон оригинала.
    const firstCall = createWithVersion.mock.calls[0]![0];
    const secondCall = createWithVersion.mock.calls[1]![0];
    expect(firstCall.id).toBe(map.get('img-1'));
    expect(firstCall.ownerId).toBe('owner-new');
    expect(firstCall.derivedFrom).toBeNull();
    expect(secondCall.id).toBe(map.get('thumb-1'));
    expect(secondCall.derivedFrom).toBe(map.get('img-1'));
  });

  it('клонирует legacy-файл (blobId=null) через get → save и пропускает заражённые файлы', async () => {
    const stream = Readable.from(Buffer.from('legacy-data'));
    const save = vi.fn(async () => ({ fileId: 'cloned-legacy' }));
    const deps: FileCloneDeps = {
      repository: {
        findByIds: vi.fn(async () => [
          makeFile({ id: 'legacy-1', blobId: null, name: 'old.docx' }),
          makeFile({ id: 'bad-1', scanStatus: 'infected' }),
        ]),
        createWithVersion: vi.fn() as never,
      },
      blobsRepo: { lockActiveByIdInTx: vi.fn() },
      txRunner: { run: async (fn) => fn({} as never) },
      get: vi.fn(async () => ({
        stream,
        mime: 'application/octet-stream',
        name: 'old.docx',
        size: 11,
      })),
      save,
      remove: vi.fn(async () => undefined),
    };

    const map = await cloneFileObjects(deps, ['legacy-1', 'bad-1'], 'owner-new');

    expect(map.get('legacy-1')).toBe('cloned-legacy');
    expect(map.has('bad-1')).toBe(false);
    expect(save).toHaveBeenCalledWith(
      { ownerId: 'owner-new', name: 'old.docx', mime: 'application/octet-stream', size: 11 },
      stream,
    );
  });

  it('удаляет уже созданные клоны (best-effort) при ошибке посреди пачки', async () => {
    const remove = vi.fn<(ids: string[]) => Promise<void>>(async () => undefined);
    const createWithVersion = vi
      .fn()
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new Error('db fail'));
    const deps: FileCloneDeps = {
      repository: {
        findByIds: vi.fn(async () => [
          makeFile({ id: 'f-1', blobId: 'b-1' }),
          makeFile({ id: 'f-2', blobId: 'b-2' }),
        ]),
        createWithVersion: createWithVersion as never,
      },
      blobsRepo: {
        lockActiveByIdInTx: vi.fn(async (_tx, id: string) => ({
          id,
          bucket: 'nodus',
          sha256: 'b'.repeat(64),
          storageKey: `files/blobs/${id}`,
          size: 100,
          state: 'active' as const,
        })),
      },
      txRunner: { run: async (fn) => fn({} as never) },
      get: vi.fn(),
      save: vi.fn(),
      remove,
    };

    await expect(cloneFileObjects(deps, ['f-1', 'f-2'], 'owner-new')).rejects.toThrow('db fail');
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove.mock.calls[0]![0]).toHaveLength(1);
  });

  it('FileStorageProvider.clone делегирует в cloneFileObjects с блокировкой активного блоба', async () => {
    const provider = new FileStorageProvider(
      {} as never,
      {
        findByIds: vi.fn(async () => [makeFile({ id: 'f-1', blobId: 'b-1' })]),
        createWithVersion: vi.fn(async (r) => r),
      } as never,
      {} as never,
      { bucket: 'nodus' } as never,
      {} as never,
      {} as never,
      { run: async (fn: (tx: unknown) => Promise<unknown>) => fn({}) } as never,
      undefined,
      {
        lockActiveByIdInTx: vi.fn(async () => ({
          id: 'b-1',
          bucket: 'nodus',
          sha256: 'c'.repeat(64),
          storageKey: 'files/blobs/b-1',
          size: 1024,
          state: 'active',
        })),
      } as never,
    );
    const map = await provider.clone(['f-1'], 'u-new');
    expect(map.has('f-1')).toBe(true);
    expect(map.get('f-1')).not.toBe('f-1');
  });
});
