import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FILE_EVENTS, filePurgedPayloadSchema } from '@nodus/contracts';

import { FilesTrashPurgeSweeper } from './files-trash-purge.sweeper.js';
import { STAGING_KEY_PREFIX } from './blob-key.util.js';

describe('FilesTrashPurgeSweeper (#1238, #1504)', () => {
  const tx = {
    marker: 'tx',
    fileObject: {
      findMany: vi.fn(async (): Promise<Array<{ id: string; derivedFrom: string | null }>> => []),
    },
  };
  const trashRepo = {
    lockExpiredTrashBatch: vi.fn(),
    collectAndDeleteInTx: vi.fn(),
    invalidateMetaCache: vi.fn(),
  };
  const driver = {
    listObjects: vi.fn(),
    remove: vi.fn(),
  };
  const contentBlobs = {
    finalizeDeletingBlobs: vi.fn(),
    cleanupStuckDeletingBatch: vi.fn(),
  };
  const txRunner = { run: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)) };
  const eventBus = { emit: vi.fn(async () => undefined) };
  const logger = { setContext: vi.fn(), info: vi.fn(), warn: vi.fn() };
  let sweeper: FilesTrashPurgeSweeper;

  beforeEach(() => {
    vi.clearAllMocks();
    tx.fileObject.findMany.mockResolvedValue([]);
    trashRepo.lockExpiredTrashBatch.mockResolvedValue([]);
    contentBlobs.finalizeDeletingBlobs.mockResolvedValue({ deletedBlobs: 0, failed: false });
    contentBlobs.cleanupStuckDeletingBatch.mockResolvedValue({
      scanned: 0,
      deleted: 0,
      failedIds: [],
    });
    driver.remove.mockResolvedValue(undefined);
    driver.listObjects.mockImplementation(async function* () {
      // Пусто по умолчанию.
    });
    sweeper = new FilesTrashPurgeSweeper(
      trashRepo as never,
      driver as never,
      contentBlobs as never,
      txRunner as never,
      eventBus as never,
      logger as never,
    );
  });

  it('sweepOnce сбрасывает metaCache после COMMIT и финализирует deleting-блобы + дочищает зависшие хвосты', async () => {
    trashRepo.lockExpiredTrashBatch.mockResolvedValueOnce(['f-1']);
    trashRepo.collectAndDeleteInTx.mockResolvedValueOnce({
      deletingBlobs: [{ id: 'b-1', storageKey: 'files/blobs/aa/bb/h-b1', size: 2048 }],
      legacyKeys: ['files/legacy-1'],
      deletedIds: ['f-1'],
      allDeletedIds: ['f-1', 'f-1-thumb'],
      freedBytes: 2548,
    });
    contentBlobs.cleanupStuckDeletingBatch.mockResolvedValueOnce({
      scanned: 3,
      deleted: 3,
      failedIds: [],
    });

    const now = Date.now();
    driver.listObjects.mockImplementationOnce(async function* () {
      // Старше 2 часов → удалить.
      yield {
        key: `${STAGING_KEY_PREFIX}old-1`,
        size: 100,
        lastModified: new Date(now - 3 * 3600_000),
      };
      // Младше 2 часов (активная загрузка!) → не трогать.
      yield {
        key: `${STAGING_KEY_PREFIX}fresh-1`,
        size: 100,
        lastModified: new Date(now - 60_000),
      };
      // Нет даты модификации → fail-safe пропуск.
      yield { key: `${STAGING_KEY_PREFIX}nodate-1`, size: 100, lastModified: null };
    });

    const res = await sweeper.sweepOnce(30);

    expect(res).toEqual({
      purgedCount: 1,
      freedBytes: 2548,
      cleanedAuxCount: 0,
      sweptDeletingBlobs: 3,
      sweptStagingObjects: 1,
    });
    expect(trashRepo.invalidateMetaCache).toHaveBeenCalledWith(['f-1', 'f-1-thumb']);
    expect(contentBlobs.finalizeDeletingBlobs).toHaveBeenCalledWith(
      [{ id: 'b-1', storageKey: 'files/blobs/aa/bb/h-b1', size: 2048 }],
      ['files/legacy-1'],
    );
    expect(driver.listObjects).toHaveBeenCalledWith(STAGING_KEY_PREFIX);
    expect(driver.remove).toHaveBeenCalledWith([`${STAGING_KEY_PREFIX}old-1`]);
  });

  it('PURGED payload ночного свипера строго по схеме контракта: actorId null + freedBytes (#1515)', async () => {
    // UUID-фикстура: filePurgedPayloadSchema валидирует z.uuid().
    const FILE_ID = '65000000-0000-4000-8000-000000000301';
    trashRepo.lockExpiredTrashBatch.mockResolvedValueOnce([FILE_ID]);
    trashRepo.collectAndDeleteInTx.mockResolvedValueOnce({
      deletingBlobs: [],
      legacyKeys: [],
      deletedIds: [FILE_ID],
      allDeletedIds: [FILE_ID],
      freedBytes: 2548,
    });

    await sweeper.sweepOnce(30);

    // eventBus.emit(tx, type, payload, meta): тип — второй аргумент, payload — третий.
    const purgedCall = (eventBus.emit.mock.calls as unknown[][]).find(
      (call) => call[1] === FILE_EVENTS.PURGED,
    );
    expect(purgedCall?.[2]).toEqual({ fileIds: [FILE_ID], actorId: null, freedBytes: 2548 });
    expect(filePurgedPayloadSchema.safeParse(purgedCall?.[2]).success).toBe(true);
  });

  it('sweepStuckDeletingBlobs пропускает неудавшиеся id через skipIds (без head-of-line блокировки)', async () => {
    contentBlobs.cleanupStuckDeletingBatch
      .mockResolvedValueOnce({ scanned: 100, deleted: 99, failedIds: ['stuck-1'] })
      .mockResolvedValueOnce({ scanned: 2, deleted: 2, failedIds: [] });

    const total = await sweeper.sweepStuckDeletingBlobs();
    expect(total).toBe(101);
    expect(contentBlobs.cleanupStuckDeletingBatch).toHaveBeenNthCalledWith(2, 5, 100, ['stuck-1']);
  });

  it('при наличии usageRegistry пропускает locked-файлы в корзине (включая через derivedFrom, #1709)', async () => {
    const usageRegistry = {
      inspectFileIds: vi.fn(
        async () =>
          new Map([
            [
              'thumb-locked',
              { fileId: 'thumb-locked', source: 'letter', locked: true, confidential: false },
            ],
            ['f-free', { fileId: 'f-free', source: 'orphan', locked: false, confidential: false }],
          ]),
      ),
      runCleanup: vi.fn(async () => []),
    };
    const sweeperWithRegistry = new FilesTrashPurgeSweeper(
      trashRepo as never,
      driver as never,
      contentBlobs as never,
      txRunner as never,
      eventBus as never,
      logger as never,
      usageRegistry as never,
    );

    tx.fileObject.findMany.mockResolvedValueOnce([{ id: 'thumb-locked', derivedFrom: 'f-locked' }]);
    trashRepo.lockExpiredTrashBatch.mockResolvedValueOnce(['f-locked', 'f-free']);
    trashRepo.collectAndDeleteInTx.mockResolvedValueOnce({
      deletingBlobs: [],
      legacyKeys: [],
      deletedIds: ['f-free'],
      allDeletedIds: ['f-free'],
      freedBytes: 512,
    });

    const partial = await sweeperWithRegistry.sweepOnce(30);
    expect(partial.purgedCount).toBe(1);
    expect(trashRepo.collectAndDeleteInTx).toHaveBeenCalledWith(tx, ['f-free'], {
      onlyTrashed: true,
      onlyRoots: true,
    });

    // Если все файлы пачки имеют locked=true, collectAndDeleteInTx не вызывается.
    vi.clearAllMocks();
    tx.fileObject.findMany.mockResolvedValueOnce([]);
    trashRepo.lockExpiredTrashBatch.mockResolvedValueOnce(['f-only-locked']);
    usageRegistry.inspectFileIds.mockResolvedValueOnce(
      new Map([
        [
          'f-only-locked',
          { fileId: 'f-only-locked', source: 'letter', locked: true, confidential: false },
        ],
      ]),
    );

    const allLocked = await sweeperWithRegistry.sweepOnce(30);
    expect(allLocked.purgedCount).toBe(0);
    expect(trashRepo.collectAndDeleteInTx).not.toHaveBeenCalled();
  });

  it('aux-уборка фильтрует кандидатов через beforeMutate: разрешает только orphan/deletedContextOnly без locked (#1709)', async () => {
    const usageRegistry = {
      runCleanup: vi
        .fn()
        .mockResolvedValueOnce(['aux-none', 'aux-locked', 'aux-live'])
        .mockResolvedValueOnce(['aux-orphan', 'aux-deleted-ctx']),
      inspectFileIds: vi.fn(
        async () =>
          new Map([
            [
              'aux-locked',
              { fileId: 'aux-locked', source: 'letter', locked: true, confidential: false },
            ],
            [
              'aux-live',
              { fileId: 'aux-live', source: 'group_chat', locked: false, confidential: false },
            ],
            [
              'aux-orphan',
              { fileId: 'aux-orphan', source: 'orphan', locked: false, confidential: false },
            ],
            [
              'aux-deleted-ctx',
              {
                fileId: 'aux-deleted-ctx',
                source: 'group_chat',
                locked: false,
                confidential: true,
                deletedContextOnly: true,
              },
            ],
          ]),
      ),
    };
    const sweeperWithRegistry = new FilesTrashPurgeSweeper(
      trashRepo as never,
      driver as never,
      contentBlobs as never,
      txRunner as never,
      eventBus as never,
      logger as never,
      usageRegistry as never,
    );

    let allowedIds: string[] = [];
    trashRepo.collectAndDeleteInTx.mockImplementationOnce(
      async (
        _tx: unknown,
        candidates: string[],
        opts: { beforeMutate?: (ids: string[]) => Promise<string[]> },
      ) => {
        allowedIds = opts.beforeMutate ? await opts.beforeMutate(candidates) : candidates;
        return {
          deletingBlobs: [{ id: 'b-aux', storageKey: 'files/blobs/aux', size: 300 }],
          legacyKeys: [],
          deletedIds: allowedIds,
          allDeletedIds: allowedIds,
          freedBytes: 300,
        };
      },
    );

    const res = await sweeperWithRegistry.sweepOnce(30);

    expect(allowedIds).toEqual(['aux-none', 'aux-orphan', 'aux-deleted-ctx']);
    expect(res.cleanedAuxCount).toBe(3);
    expect(res.freedBytes).toBe(300);
    expect(trashRepo.invalidateMetaCache).toHaveBeenCalledWith([
      'aux-none',
      'aux-orphan',
      'aux-deleted-ctx',
    ]);
    expect(eventBus.emit).toHaveBeenCalledWith(
      tx,
      FILE_EVENTS.TEXT_PURGED,
      { fileIds: ['aux-none', 'aux-orphan', 'aux-deleted-ctx'] },
      expect.objectContaining({ aggregateType: 'file', aggregateId: 'aux-none' }),
    );
    expect(contentBlobs.finalizeDeletingBlobs).toHaveBeenCalledWith(
      [{ id: 'b-aux', storageKey: 'files/blobs/aux', size: 300 }],
      [],
    );
  });
});
