import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import {
  cloneFileObjects,
  MAX_SYNC_LEGACY_CLONE_BYTES,
  type FileCloneDeps,
} from './file-storage-clone.helper.js';
import { FileStorageProvider } from './file-storage.provider.js';
import { FilesRepository, type CreateFileObjectInput } from './files.repository.js';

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

/** Создаёт мок `lockActiveByIdsInTx`, возвращающий активные блобы для всех переданных id. */
const mockLockActiveBlobs = () =>
  vi.fn(async (_tx: unknown, ids: readonly string[]) => {
    return new Map(
      ids.map((id) => [
        id,
        {
          id,
          bucket: 'nodus',
          sha256: 'a'.repeat(64),
          storageKey: `files/blobs/${id}`,
          size: 1024,
          state: 'active' as const,
        },
      ]),
    );
  });

describe('cloneFileObjects — батч-CAS, карантин derivedFrom и защита стримов (#2006)', () => {
  it('клонирует CAS-файлы и миниатюры в ОДНОЙ транзакции одним батчем createManyWithVersions с перепривязкой derivedFrom', async () => {
    const createManyWithVersions = vi.fn<(rows: readonly CreateFileObjectInput[]) => Promise<void>>(
      async () => {},
    );
    const txRun = vi.fn(async (fn: (tx: never) => Promise<unknown>) => fn({} as never));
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
        createManyWithVersions,
      },
      blobsRepo: { lockActiveByIdsInTx: mockLockActiveBlobs() },
      txRunner: { run: txRun as never },
      get: vi.fn(),
      save: vi.fn(),
      remove: vi.fn(async () => undefined),
    };

    const map = await cloneFileObjects(deps, ['thumb-1', 'img-1', 'img-1'], 'owner-new');

    expect(map.size).toBe(2);
    expect(txRun).toHaveBeenCalledTimes(1);
    expect(createManyWithVersions).toHaveBeenCalledTimes(1);
    expect(deps.get).not.toHaveBeenCalled();
    expect(deps.save).not.toHaveBeenCalled();
    const batch = createManyWithVersions.mock.calls[0]![0];
    expect(batch).toHaveLength(2);
    expect(batch[0]!.id).toBe(map.get('img-1'));
    expect(batch[0]!.ownerId).toBe('owner-new');
    expect(batch[0]!.derivedFrom).toBeNull();
    expect(batch[1]!.id).toBe(map.get('thumb-1'));
    expect(batch[1]!.derivedFrom).toBe(map.get('img-1'));
  });

  it('не клонирует миниатюру (derivedFrom) заражённого или отсутствующего корня (защита карантина)', async () => {
    const createManyWithVersions = vi.fn(async () => undefined);
    const deps: FileCloneDeps = {
      repository: {
        findByIds: vi.fn(async () => [
          makeFile({ id: 'infected-root', blobId: 'b-bad', scanStatus: 'infected' }),
          makeFile({ id: 'thumb-of-infected', blobId: 'b-t1', derivedFrom: 'infected-root' }),
          makeFile({ id: 'thumb-orphan', blobId: 'b-t2', derivedFrom: 'deleted-root' }),
        ]),
        createManyWithVersions,
      },
      blobsRepo: { lockActiveByIdsInTx: mockLockActiveBlobs() },
      txRunner: { run: async (fn) => fn({} as never) },
      get: vi.fn(),
      save: vi.fn(),
      remove: vi.fn(async () => undefined),
    };

    const map = await cloneFileObjects(
      deps,
      ['infected-root', 'thumb-of-infected', 'thumb-orphan'],
      'owner-new',
    );
    expect(map.size).toBe(0);
    expect(createManyWithVersions).toHaveBeenCalledWith([], expect.anything());
  });

  it('клонирует legacy-файл через get → save, разрушает поток при сбое save и соблюдает лимит объёма', async () => {
    const stream = Readable.from(Buffer.from('legacy-data'));
    const save = vi.fn(async () => ({ fileId: 'cloned-legacy' }));
    const deps: FileCloneDeps = {
      repository: {
        findByIds: vi.fn(async () => [
          makeFile({ id: 'legacy-1', blobId: null, name: 'old.docx' }),
        ]),
        createManyWithVersions: vi.fn(async () => undefined),
      },
      blobsRepo: { lockActiveByIdsInTx: vi.fn(async () => new Map()) },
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

    const map = await cloneFileObjects(deps, ['legacy-1'], 'owner-new');
    expect(map.get('legacy-1')).toBe('cloned-legacy');

    // При ошибке save незавершённый S3-поток гарантированно уничтожается в finally.
    const danglingStream = new Readable({ read() {} });
    const warn = vi.fn();
    const failDeps: FileCloneDeps = {
      ...deps,
      get: vi.fn(async () => ({
        stream: danglingStream,
        mime: 'application/pdf',
        name: 'a.pdf',
        size: 100,
      })),
      save: vi.fn(async () => {
        throw new Error('save rejected');
      }),
      warn,
    };
    await expect(cloneFileObjects(failDeps, ['legacy-1'], 'owner-new')).rejects.toThrow(
      'save rejected',
    );
    expect(danglingStream.destroyed).toBe(true);

    // Превышение синхронного бюджета legacy-файлов отклоняется 413 PAYLOAD_TOO_LARGE.
    const hugeDeps: FileCloneDeps = {
      ...deps,
      repository: {
        findByIds: vi.fn(async () => [
          makeFile({ id: 'huge-1', blobId: null, size: MAX_SYNC_LEGACY_CLONE_BYTES + 1 }),
        ]),
        createManyWithVersions: vi.fn(async () => undefined),
      },
    };
    await expect(cloneFileObjects(hugeDeps, ['huge-1'], 'owner-new')).rejects.toMatchObject({
      code: ErrorCode.PAYLOAD_TOO_LARGE,
    });
  });

  it('удаляет созданные клоны и логирует warn при сбое уборки, а FileStorageProvider.clone делегирует батч', async () => {
    const warn = vi.fn();
    const remove = vi.fn<(ids: string[]) => Promise<void>>(async () => {
      throw new Error('cleanup boom');
    });
    const deps: FileCloneDeps = {
      repository: {
        findByIds: vi.fn(async () => [
          makeFile({ id: 'f-1', blobId: 'b-1' }),
          makeFile({ id: 'f-2', blobId: null }),
        ]),
        createManyWithVersions: vi.fn(async () => undefined),
      },
      blobsRepo: { lockActiveByIdsInTx: mockLockActiveBlobs() },
      txRunner: { run: async (fn) => fn({} as never) },
      get: vi.fn(async () => {
        throw new Error('s3 down');
      }),
      save: vi.fn(),
      remove,
      warn,
    };

    await expect(cloneFileObjects(deps, ['f-1', 'f-2'], 'owner-new')).rejects.toThrow('s3 down');
    expect(remove).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);

    const provider = new FileStorageProvider(
      {} as never,
      {
        findByIds: vi.fn(async () => [makeFile({ id: 'f-1', blobId: 'b-1' })]),
        createManyWithVersions: vi.fn(async () => undefined),
      } as never,
      {} as never,
      { bucket: 'nodus' } as never,
      {} as never,
      {} as never,
      { run: async (fn: (tx: unknown) => Promise<unknown>) => fn({}) } as never,
      undefined,
      { lockActiveByIdsInTx: mockLockActiveBlobs() } as never,
    );
    const map = await provider.clone(['f-1'], 'u-new');
    expect(map.has('f-1')).toBe(true);
    expect(map.get('f-1')).not.toBe('f-1');

    // FilesRepository.createManyWithVersions вставляет объекты и версии ровно 2 запросами createMany.
    const fileObjectCreateMany = vi.fn(async () => ({ count: 2 }));
    const fileVersionCreateMany = vi.fn(async () => ({ count: 2 }));
    const repo = new FilesRepository({} as never);
    const tx = {
      fileObject: { createMany: fileObjectCreateMany },
      fileVersion: { createMany: fileVersionCreateMany },
    } as never;
    await repo.createManyWithVersions([], tx);
    expect(fileObjectCreateMany).not.toHaveBeenCalled();
    await repo.createManyWithVersions(
      [
        {
          id: 'new-1',
          ownerId: 'u-1',
          bucket: 'nodus',
          key: 'k-1',
          blobId: 'b-1',
          name: 'a.pdf',
          mime: 'application/pdf',
          size: 10,
        },
        {
          id: 'new-2',
          ownerId: 'u-1',
          bucket: 'nodus',
          key: 'k-2',
          blobId: 'b-2',
          name: 't.webp',
          mime: 'image/webp',
          size: 5,
          derivedFrom: 'new-1',
        },
      ],
      tx,
    );
    expect(fileObjectCreateMany).toHaveBeenCalledTimes(1);
    expect(fileVersionCreateMany).toHaveBeenCalledTimes(1);
  });
});
