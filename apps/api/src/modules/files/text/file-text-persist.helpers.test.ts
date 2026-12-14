import { describe, expect, it, vi } from 'vitest';

import { FileAccessRegistry } from '../../../core/ports/file-access.registry.js';
import { FilesRepository } from '../files.repository.js';
import { persistImageTriageTx, persistPdfTriageTx } from '../ocr/file-ocr-persist.js';
import { persistImageTextExtract, persistNativeTextExtract } from './file-text-persist.helpers.js';

const FILE = {
  id: '11111111-1111-4111-8111-111111111111',
  ownerId: 'u1',
  bucket: 'b',
  key: 'k',
  blobId: null,
  version: 1,
  name: 'doc.pdf',
  mime: 'application/pdf',
  size: 100,
  scanStatus: 'clean',
  derivedFrom: null,
  createdAt: new Date(),
};

describe('file-text-persist.helpers, FilesRepository.deleteTextExtracts и FileAccessRegistry (#1264)', () => {
  it('FilesRepository.deleteTextExtracts берёт FOR UPDATE в $transaction / tx и обрабатывает пустой список', async () => {
    const queryRaw = vi.fn(async () => []);
    const delPages = vi.fn(async () => ({ count: 2 }));
    const delExtracts = vi.fn(async () => ({ count: 1 }));
    const txDb = {
      $queryRaw: queryRaw,
      fileTextPage: { deleteMany: delPages },
      fileTextExtract: { deleteMany: delExtracts },
    };
    const prisma = {
      ...txDb,
      $transaction: vi.fn(async (cb: (tx: typeof txDb) => Promise<number>) => cb(txDb)),
    };
    const repo = new FilesRepository(prisma as never);

    expect(await repo.deleteTextExtracts([])).toBe(0);
    expect(await repo.deleteTextExtracts(['f1', 'f1'])).toBe(1);
    expect(prisma.$transaction).toHaveBeenCalledOnce();
    expect(queryRaw).toHaveBeenCalledOnce();
    expect(delPages).toHaveBeenCalledWith({ where: { fileId: { in: ['f1'] } } });

    // Внешний tx: выполняется напрямую без вложенной $transaction.
    expect(await repo.deleteTextExtracts(['f2'], txDb as never)).toBe(1);
    expect(prisma.$transaction).toHaveBeenCalledOnce();
  });

  it('FileAccessRegistry.isTextDenied пробрасывает tx и filterTextDenied отбирает запрещённые fileIds', async () => {
    const txMarker = { __tx: true };
    const c1 = {
      fileAccessContext: 'letter',
      check: vi.fn(),
      isTextDenied: vi.fn(async (id: string) => id === 'f-secret'),
    };
    const c2 = { fileAccessContext: 'chat', check: vi.fn() };
    const registry = new FileAccessRegistry({
      getProviders: () => [{ instance: c1 }, { instance: c2 }],
    } as never);
    registry.onModuleInit();

    expect(await registry.isTextDenied('f-secret', txMarker as never)).toBe(true);
    expect(c1.isTextDenied).toHaveBeenCalledWith('f-secret', txMarker);

    const denied = await registry.filterTextDenied(['f-open', 'f-secret', 'f-secret']);
    expect([...denied]).toEqual(['f-secret']);
  });

  it('persistNativeTextExtract и persistImageTextExtract проверяют isTextDenied под lockFile и поддерживают fallback без txRunner', async () => {
    const pagesRepo = {
      lockFile: vi.fn(async () => ({
        version: FILE.version,
        deletedAt: null,
        scanStatus: 'clean',
      })),
      deleteAllByFileIds: vi.fn(async () => 1),
      findByFileVersion: vi.fn(async () => []),
      upsertPages: vi.fn(async () => undefined),
      saveExtractSummary: vi.fn(async () => undefined),
    };
    const txRunner = { run: async (fn: (tx: unknown) => Promise<void>) => fn({ tx: 1 }) };
    const repo = { saveTextExtract: vi.fn(async () => undefined) };
    const extracted = {
      kind: 'pdf' as const,
      pages: [{ page: 1, text: 'hello' }],
      totalPages: 1,
      chars: 5,
      truncated: false,
      scannedPages: [],
    };
    const nativePages = [
      {
        page: 1,
        text: 'hello',
        source: 'native' as const,
        confidence: null,
        ocrStatus: 'ready' as const,
      },
    ];

    // Конфиденциальный файл под lockFile → сносит кэш и бросает ошибку.
    await expect(
      persistNativeTextExtract(
        {
          repo: repo as never,
          pagesRepo: pagesRepo as never,
          txRunner: txRunner as never,
          accessRegistry: { isTextDenied: vi.fn(async () => true) } as never,
          onDenied: () => new Error('FORBIDDEN'),
        },
        FILE,
        extracted,
        nativePages,
      ),
    ).rejects.toThrow('FORBIDDEN');
    expect(pagesRepo.deleteAllByFileIds).toHaveBeenCalledWith([FILE.id], { tx: 1 });

    // Разрешённый файл сохраняется через txRunner, а без txRunner — через repo.saveTextExtract.
    await persistNativeTextExtract(
      {
        repo: repo as never,
        pagesRepo: pagesRepo as never,
        txRunner: txRunner as never,
        accessRegistry: { isTextDenied: vi.fn(async () => false) } as never,
        onDenied: () => new Error('FORBIDDEN'),
      },
      FILE,
      extracted,
      nativePages,
    );
    expect(pagesRepo.saveExtractSummary).toHaveBeenCalledOnce();

    await persistNativeTextExtract(
      {
        repo: repo as never,
        pagesRepo: pagesRepo as never,
        onDenied: () => new Error('FORBIDDEN'),
      },
      FILE,
      extracted,
      nativePages,
    );
    expect(repo.saveTextExtract).toHaveBeenCalledOnce();

    // persistImageTextExtract: ветки isTextDenied, txRunner ok, и без txRunner.
    const imageData = {
      ocrStatus: 'ready' as const,
      pageInputs: nativePages,
      response: {
        fileId: FILE.id,
        name: FILE.name,
        kind: 'image' as const,
        totalPages: 1,
        pagesRead: 1,
        pages: [{ page: 1, text: 'hello' }],
        chars: 5,
        truncated: false,
        scannedPages: [],
      },
    };
    await expect(
      persistImageTextExtract(
        {
          pagesRepo: pagesRepo as never,
          txRunner: txRunner as never,
          accessRegistry: { isTextDenied: vi.fn(async () => true) } as never,
          onDenied: () => new Error('DENIED_IMG'),
        },
        FILE,
        imageData,
      ),
    ).rejects.toThrow('DENIED_IMG');

    await persistImageTextExtract(
      {
        pagesRepo: pagesRepo as never,
        txRunner: txRunner as never,
        accessRegistry: { isTextDenied: vi.fn(async () => false) } as never,
        onDenied: () => new Error('DENIED_IMG'),
      },
      FILE,
      imageData,
    );
    await persistImageTextExtract(
      { pagesRepo: pagesRepo as never, onDenied: () => new Error('DENIED_IMG') },
      FILE,
      imageData,
    );
    expect(pagesRepo.saveExtractSummary).toHaveBeenCalledTimes(3);
  });

  it('persistPdfTriageTx и persistImageTriageTx абортируют запись при isTextDenied под lockFile', async () => {
    const pagesRepo = {
      lockFile: vi.fn(async () => ({ version: 1, deletedAt: null, scanStatus: 'clean' })),
      deleteAllByFileIds: vi.fn(async () => 1),
      upsertPages: vi.fn(),
    };
    const deps = {
      pagesRepo: pagesRepo as never,
      accessRegistry: { isTextDenied: vi.fn(async () => true) } as never,
      txRunner: { run: async (fn: (tx: unknown) => Promise<void>) => fn({ tx: 2 }) } as never,
      eventBus: { emit: vi.fn() } as never,
    };

    expect(
      await persistPdfTriageTx(deps, {
        file: { id: FILE.id, version: 1 },
        initialPages: [],
        ocrNeeded: [1],
        totalPages: 1,
        contentSha256: 'sha',
      }),
    ).toEqual({ aborted: true, remainingOcrPages: [] });

    expect(
      await persistImageTriageTx(deps, {
        file: { id: FILE.id, version: 1 },
        contentSha256: 'sha',
      }),
    ).toEqual({ aborted: true, needsOcr: false });

    expect(pagesRepo.deleteAllByFileIds).toHaveBeenCalledTimes(2);
    expect(pagesRepo.upsertPages).not.toHaveBeenCalled();
  });

  it('устаревший v1 не перезаписывает v2 после FOR UPDATE, а deletedAt/infected сносит кэш', async () => {
    const pagesRepo = {
      lockFile: vi.fn(async () => ({
        version: 2,
        deletedAt: null as Date | null,
        scanStatus: 'clean',
      })),
      deleteAllByFileIds: vi.fn(async () => 1),
      findByFileVersion: vi.fn(async () => []),
      upsertPages: vi.fn(async () => undefined),
      saveExtractSummary: vi.fn(async () => undefined),
    };
    const txRunner = { run: async (fn: (tx: unknown) => Promise<void>) => fn({ tx: 3 }) };
    const eventBus = { emit: vi.fn(async () => undefined) };
    const nativePages = [
      {
        page: 1,
        text: 'v1',
        source: 'native' as const,
        confidence: null,
        ocrStatus: 'ready' as const,
      },
    ];

    // В БД уже версия 2: воркер v1 выходит без записи, без очистки v2 и без события.
    await persistNativeTextExtract(
      {
        repo: { saveTextExtract: vi.fn() } as never,
        pagesRepo: pagesRepo as never,
        txRunner: txRunner as never,
        accessRegistry: { isTextDenied: vi.fn(async () => false) } as never,
        onDenied: () => new Error('DENIED'),
      },
      FILE,
      {
        kind: 'pdf',
        pages: [{ page: 1, text: 'v1' }],
        totalPages: 1,
        chars: 2,
        truncated: false,
        scannedPages: [],
      },
      nativePages,
    );
    expect(pagesRepo.upsertPages).not.toHaveBeenCalled();
    expect(pagesRepo.saveExtractSummary).not.toHaveBeenCalled();
    expect(pagesRepo.deleteAllByFileIds).not.toHaveBeenCalled();

    // Помечаем файл удалённым — запись отменяется, кэш сносится.
    pagesRepo.lockFile.mockResolvedValueOnce({
      version: 1,
      deletedAt: new Date(),
      scanStatus: 'clean',
    });
    expect(
      await persistPdfTriageTx(
        {
          pagesRepo: pagesRepo as never,
          accessRegistry: { isTextDenied: vi.fn(async () => false) } as never,
          txRunner: txRunner as never,
          eventBus: eventBus as never,
        },
        {
          file: { id: FILE.id, version: 1 },
          initialPages: nativePages,
          ocrNeeded: [],
          totalPages: 1,
          contentSha256: 'sha',
        },
      ),
    ).toEqual({ aborted: true, remainingOcrPages: [] });
    expect(pagesRepo.deleteAllByFileIds).toHaveBeenCalledWith([FILE.id], { tx: 3 });
    expect(pagesRepo.upsertPages).not.toHaveBeenCalled();
    expect(eventBus.emit).not.toHaveBeenCalled();
  });
});
