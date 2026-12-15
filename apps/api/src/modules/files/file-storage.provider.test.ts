import { Readable } from 'node:stream';

import { describe, expect, it, vi } from 'vitest';
import {
  FILE_EVENTS,
  filePurgedPayloadSchema,
  fileRestoredPayloadSchema,
  fileTrashedPayloadSchema,
} from '@nodus/contracts';

import { FileStorageProvider } from './file-storage.provider.js';
import { FilesRepository } from './files.repository.js';

describe('FileStorageProvider.getDerivative (#464)', () => {
  function makeProvider() {
    const driver = {
      get: vi.fn().mockResolvedValue(Readable.from(Buffer.from('%PDF-1.4'))),
      put: vi.fn(),
      remove: vi.fn(),
    };
    const repository = {
      findById: vi.fn().mockResolvedValue({
        id: 'f-1',
        name: 'Договор № 12.docx',
        mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        version: 2,
        key: 'k-1',
        blobId: 'b-1',
        size: 100,
        scanStatus: 'clean',
      }),
    };
    const derivatives = {
      find: vi.fn().mockResolvedValue({
        status: 'ready',
        key: 'k-pdf',
        blobId: 'b-pdf',
        mime: 'application/pdf',
        size: 2048,
      }),
    };
    const contentBlobs = {
      storeStream: vi.fn(async () => ({
        blob: { id: 'b-new', storageKey: 'files/blobs/aa/aa/h-b-new', size: 12 },
        size: 12,
      })),
      finalizeDeletingBlobs: vi.fn(async () => ({ deletedBlobs: 0, failed: false })),
    };
    const trashRepo = {
      collectAndDeleteInTx: vi.fn(async () => ({
        deletingBlobs: [{ id: 'b-1', storageKey: 'files/blobs/aa/aa/h-b-1', size: 100 }],
        legacyKeys: ['files/old'],
        deletedIds: ['f-1'],
        allDeletedIds: ['f-1', 'f-1-child'],
        freedBytes: 100,
      })),
      trashFiles: vi.fn(async () => ({
        affectedIds: ['f-1'],
        allIds: ['f-1', 'f-1-child'],
        freedBytes: 100,
      })),
      restoreFiles: vi.fn(async () => ({
        affectedIds: ['f-1'],
        allIds: ['f-1', 'f-1-child'],
        restoredBytes: 100,
      })),
      invalidateMetaCache: vi.fn(),
    };
    const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) };
    const eventBus = { emit: vi.fn(async () => undefined) };
    const provider = new FileStorageProvider(
      driver as never,
      repository as never,
      derivatives as never,
      { bucket: 'nodus' } as never,
      contentBlobs as never,
      trashRepo as never,
      txRunner as never,
      eventBus as never,
    );
    return {
      provider,
      driver,
      repository,
      derivatives,
      contentBlobs,
      trashRepo,
      txRunner,
      eventBus,
    };
  }

  it('отдаёт готовую PDF-производную с именем <basename>.pdf', async () => {
    const ctx = makeProvider();
    const res = await ctx.provider.getDerivative('f-1', 'pdf');
    expect(res).not.toBeNull();
    expect(res!.mime).toBe('application/pdf');
    expect(res!.name).toMatch(/\.pdf$/);
    expect(res!.size).toBe(2048);
  });

  it('возвращает null, если файла/производной нет, статус не ready или драйвер упал', async () => {
    const ctx = makeProvider();
    ctx.repository.findById.mockResolvedValueOnce(null);
    expect(await ctx.provider.getDerivative('missing', 'pdf')).toBeNull();

    ctx.derivatives.find.mockResolvedValueOnce({ status: 'pending', key: null });
    expect(await ctx.provider.getDerivative('f-1', 'pdf')).toBeNull();

    ctx.driver.get.mockRejectedValueOnce(new Error('NoSuchKey'));
    expect(await ctx.provider.getDerivative('f-1', 'pdf')).toBeNull();
  });

  it('payloadы TRASHED/RESTORED/PURGED строго соответствуют Zod-схемам контрактов (#1515)', async () => {
    const ctx = makeProvider();
    // UUID-фикстуры: схемы контрактов валидируют z.uuid() — короткие id из
    // общих фикстур ('f-1') не пройдут Zod и не доказывают соответствие.
    const FILE_A = '10000000-0000-4000-8000-000000000001';
    const ACTOR = '20000000-0000-4000-8000-000000000002';
    ctx.trashRepo.collectAndDeleteInTx.mockImplementation(async () => ({
      deletingBlobs: [],
      legacyKeys: [],
      deletedIds: [FILE_A],
      allDeletedIds: [FILE_A],
      freedBytes: 100,
    }));
    ctx.trashRepo.trashFiles.mockImplementation(async () => ({
      affectedIds: [FILE_A],
      allIds: [FILE_A],
      freedBytes: 100,
    }));
    ctx.trashRepo.restoreFiles.mockImplementation(async () => ({
      affectedIds: [FILE_A],
      allIds: [FILE_A],
      restoredBytes: 100,
    }));

    await ctx.provider.trash([FILE_A], { deletedBy: ACTOR, reason: 'admin_cleanup' });
    await ctx.provider.restore([FILE_A], ACTOR);
    await ctx.provider.purgePermanently([FILE_A], ACTOR, { onlyTrashed: true });

    // eventBus.emit(tx, type, payload, meta): тип — второй аргумент, payload — третий.
    const payloads = (ctx.eventBus.emit.mock.calls as unknown[][])
      .map((call) => ({ type: call[1] as string, payload: call[2] }))
      .filter(({ type }) =>
        [FILE_EVENTS.TRASHED, FILE_EVENTS.RESTORED, FILE_EVENTS.PURGED].includes(type as never),
      );

    expect(payloads).toEqual([
      {
        type: FILE_EVENTS.TRASHED,
        payload: { fileIds: [FILE_A], reason: 'admin_cleanup', actorId: ACTOR },
      },
      {
        type: FILE_EVENTS.RESTORED,
        payload: { fileIds: [FILE_A], actorId: ACTOR },
      },
      {
        type: FILE_EVENTS.PURGED,
        payload: { fileIds: [FILE_A], actorId: ACTOR, freedBytes: 100 },
      },
    ]);

    // Zod-валидация против контрактов: рассинхрон (deletedBy/purgedBy/restoredBy
    // вместо actorId, отсутствие freedBytes) роняет этот тест.
    const schemas = {
      [FILE_EVENTS.TRASHED]: fileTrashedPayloadSchema,
      [FILE_EVENTS.RESTORED]: fileRestoredPayloadSchema,
      [FILE_EVENTS.PURGED]: filePurgedPayloadSchema,
    } as const;
    for (const { type, payload } of payloads) {
      expect(
        (
          schemas[type as keyof typeof schemas] as {
            safeParse: (p: unknown) => { success: boolean };
          }
        ).safeParse(payload).success,
        `схема ${String(type)}`,
      ).toBe(true);
    }
  });

  it('блокирует отдачу get() и getDerivative() для заражённого файла (scanStatus = infected, фикс F3)', async () => {
    const ctx = makeProvider();
    ctx.repository.findById.mockResolvedValue({
      id: 'f-bad',
      name: 'evil.docx',
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      version: 1,
      key: 'k-bad',
      blobId: 'b-bad',
      size: 100,
      scanStatus: 'infected',
    });
    expect(await ctx.provider.get('f-bad')).toBeNull();
    expect(await ctx.provider.getDerivative('f-bad', 'pdf')).toBeNull();
    expect(ctx.driver.get).not.toHaveBeenCalled();
  });

  it('remove / trash / restore / purgePermanently / finalizeDeletingBlobs соблюдают порядок БД→SILO и сброс кэша (#1504)', async () => {
    const ctx = makeProvider();

    await ctx.provider.remove(['f-1']);
    expect(ctx.trashRepo.collectAndDeleteInTx).toHaveBeenCalledWith(
      expect.anything(),
      ['f-1'],
      expect.objectContaining({ onlyRoots: false }),
    );
    expect(ctx.eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      FILE_EVENTS.TEXT_PURGED,
      { fileIds: ['f-1', 'f-1-child'] },
      expect.anything(),
    );
    expect(ctx.trashRepo.invalidateMetaCache).toHaveBeenCalledWith(['f-1', 'f-1-child']);
    expect(ctx.contentBlobs.finalizeDeletingBlobs).toHaveBeenCalledWith(
      [{ id: 'b-1', storageKey: 'files/blobs/aa/aa/h-b-1', size: 100 }],
      ['files/old'],
    );

    const trashed = await ctx.provider.trash(['f-1'], {
      deletedBy: 'u-1',
      reason: 'admin_cleanup',
    });
    expect(trashed).toEqual({ affectedCount: 1, freedBytes: 100, affectedIds: ['f-1'] });

    const restored = await ctx.provider.restore(['f-1'], 'u-1');
    expect(restored).toEqual({ affectedCount: 1, restoredBytes: 100, affectedIds: ['f-1'] });

    const purged = await ctx.provider.purgePermanently(['f-1'], 'u-1', { onlyTrashed: true });
    expect(purged).toEqual({ affectedCount: 1, freedBytes: 100, affectedIds: ['f-1'] });

    await ctx.provider.finalizeDeletingBlobs([], ['files/x']);
    expect(ctx.contentBlobs.finalizeDeletingBlobs).toHaveBeenLastCalledWith([], ['files/x']);
  });

  it('FilesRepository.metaCacheEpoch не кэширует устаревший in-flight снимок после invalidateMetaCache (#1504)', async () => {
    let resolveFirst!: (val: unknown) => void;
    const staleRow = {
      id: 'f-race',
      ownerId: 'u-1',
      bucket: 'nodus',
      key: 'files/blobs/aa/bb/h-1',
      blobId: 'b-1',
      version: 1,
      name: 'doc.docx',
      mime: 'application/pdf',
      size: 100,
      scanStatus: 'clean',
      derivedFrom: null,
      createdAt: new Date(),
    };
    const prisma = {
      fileObject: {
        findFirst: vi
          .fn()
          .mockImplementationOnce(() => new Promise((r) => (resolveFirst = r)))
          .mockResolvedValueOnce(null),
      },
    };
    const repo = new FilesRepository(prisma as never);
    const inFlight = repo.findById('f-race');
    // Конкурентное удаление сбрасывает кэш, пока findFirst ещё не вернулся.
    repo.invalidateMetaCache(['f-race']);
    resolveFirst(staleRow);
    await inFlight;

    // Повторный вызов НЕ должен получить залипшую строку из кэша — идёт в БД и видит null.
    expect(await repo.findById('f-race')).toBeNull();
    expect(prisma.fileObject.findFirst).toHaveBeenCalledTimes(2);
  });
});
