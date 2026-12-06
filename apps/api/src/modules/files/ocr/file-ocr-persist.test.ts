import { FILE_EVENTS } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { FileTextPurgerProvider } from '../ports/file-text-purger.provider.js';
import { buildImageOcrData } from '../text/file-text.helpers.js';
import { FileTextPagesRepository } from '../text/file-text-pages.repository.js';
import { markOcrJobFailedTx, persistImageTriageTx, persistOcrPagesTx } from './file-ocr-persist.js';

describe('file-ocr-persist и аудит-фиксы OCR/FileText (#1264)', () => {
  it('upsertPages дедуплицирует дубли номеров страниц (защита от PG ERROR 21000)', async () => {
    const executeRaw = vi.fn<(query: { values: unknown[] }) => Promise<number>>(async () => 2);
    const prisma = {
      fileTextPage: { deleteMany: vi.fn(async () => ({ count: 0 })) },
      $executeRaw: executeRaw,
    };
    const repo = new FileTextPagesRepository(prisma as never);
    await repo.upsertPages('f1', 1, [
      { page: 1, text: 'old', source: 'ocr', confidence: 0.5, ocrStatus: 'ready' },
      { page: 1, text: 'fresh', source: 'ocr', confidence: 0.95, ocrStatus: 'ready' },
      { page: 2, text: 'p2', source: 'ocr', confidence: 0.9, ocrStatus: 'ready' },
    ]);
    expect(executeRaw).toHaveBeenCalledOnce();
    const sqlArg = executeRaw.mock.calls[0]?.[0];
    // Массив pageNums содержит уникальные [1, 2], а текст для стр. 1 — 'fresh' (last-wins).
    expect(sqlArg?.values).toContainEqual([1, 2]);
    expect(sqlArg?.values).toContainEqual(['fresh', 'p2']);
  });

  it('persistImageTriageTx не сбрасывает totalPages многостраничного partial TIFF и переводит только failed в pending', async () => {
    const pagesRepo = {
      lockFile: vi.fn(async () => ({ version: 1, deletedAt: null, scanStatus: 'clean' })),
      findByFileVersion: vi
        .fn()
        .mockResolvedValueOnce([
          { page: 1, text: 'Стр 1', source: 'ocr', confidence: 0.9, ocrStatus: 'ready' },
          { page: 2, text: '', source: 'ocr', confidence: null, ocrStatus: 'failed' },
        ])
        .mockResolvedValueOnce([
          { page: 1, text: 'Стр 1', source: 'ocr', confidence: 0.9, ocrStatus: 'ready' },
          { page: 2, text: '', source: 'ocr', confidence: null, ocrStatus: 'pending' },
        ]),
      findExtractTotalPages: vi.fn(async () => 5),
      upsertPages: vi.fn(async () => undefined),
      saveExtractSummary: vi.fn(async () => undefined),
      deleteAllByFileIds: vi.fn(async () => 0),
    };
    const res = await persistImageTriageTx(
      {
        pagesRepo: pagesRepo as never,
        accessRegistry: { isTextDenied: vi.fn(async () => false) } as never,
        txRunner: { run: async (fn: (tx: unknown) => Promise<void>) => fn({}) } as never,
        eventBus: { emit: vi.fn(async () => undefined) } as never,
      },
      { file: { id: 'tiff-1', version: 1 }, contentSha256: 'sha' },
    );
    expect(res).toEqual({ aborted: false, needsOcr: true });
    expect(pagesRepo.upsertPages).toHaveBeenCalledWith(
      'tiff-1',
      1,
      [{ page: 2, text: '', source: 'ocr', confidence: null, ocrStatus: 'pending' }],
      expect.anything(),
    );
    expect(pagesRepo.saveExtractSummary).toHaveBeenCalledWith(
      expect.objectContaining({ totalPages: 5 }),
      expect.anything(),
    );
  });

  it('markOcrJobFailedTx пробрасывает tx в markExtractFailed (нет self-deadlock) и чистит кэш при isTextDenied', async () => {
    const txMarker = { __tx: true };
    const pagesRepo = {
      lockFile: vi.fn(async () => ({ version: 1, deletedAt: null, scanStatus: 'clean' })),
      markPagesFailed: vi.fn(async () => undefined),
      findByFileVersion: vi.fn(async () => []),
      markExtractFailed: vi.fn(async () => undefined),
      deleteAllByFileIds: vi.fn(async () => 1),
    };
    const txRunner = { run: async (fn: (tx: unknown) => Promise<void>) => fn(txMarker) };
    await markOcrJobFailedTx(
      {
        pagesRepo: pagesRepo as never,
        accessRegistry: { isTextDenied: vi.fn(async () => false) } as never,
        txRunner: txRunner as never,
        eventBus: { emit: vi.fn() } as never,
      },
      {
        kind: 'chunk',
        fileId: 'f-deadlock',
        version: 1,
        fileKind: 'pdf',
        pages: [1],
        sourceKind: 'letter',
        contentSha256: 'sha',
      },
      'Timeout',
    );
    expect(pagesRepo.markExtractFailed).toHaveBeenCalledWith('f-deadlock', 'Timeout', 1, txMarker);

    // Если файл стал конфиденциальным — сносим кэш и не пишем failed-запись (ADR-0050).
    pagesRepo.markExtractFailed.mockClear();
    await markOcrJobFailedTx(
      {
        pagesRepo: pagesRepo as never,
        accessRegistry: { isTextDenied: vi.fn(async () => true) } as never,
        txRunner: txRunner as never,
        eventBus: { emit: vi.fn() } as never,
      },
      { kind: 'triage', fileId: 'f-secret', version: 1, sourceKind: 'letter' },
      'Timeout',
    );
    expect(pagesRepo.deleteAllByFileIds).toHaveBeenCalledWith(['f-secret'], txMarker);
    expect(pagesRepo.markExtractFailed).not.toHaveBeenCalled();
  });

  it('FileTextPurgerProvider публикует FILE_EVENTS.TEXT_PURGED в транзакции и buildImageOcrData ставит partial', async () => {
    const emit = vi.fn(async () => undefined);
    const deleteTextExtracts = vi.fn(async () => 2);
    const purger = new FileTextPurgerProvider(
      { deleteTextExtracts } as never,
      { run: async (fn: (tx: unknown) => Promise<number>) => fn({ tx: 1 }) } as never,
      { emit } as never,
    );
    const count = await purger.purgeByFileIds(['f1', 'f1', 'f2']);
    expect(count).toBe(2);
    expect(deleteTextExtracts).toHaveBeenCalledWith(['f1', 'f2'], { tx: 1 });
    expect(emit).toHaveBeenCalledWith({ tx: 1 }, FILE_EVENTS.TEXT_PURGED, {
      fileIds: ['f1', 'f2'],
    });

    const partial = buildImageOcrData({ id: 'img-1', name: 'scan.tiff' } as never, {
      totalPages: 2,
      elapsedMs: 10,
      pages: [
        { page: 1, text: 'Текст стр 1', confidence: 0.9, rotation: 0 },
        { page: 2, text: '', confidence: 0, rotation: 0, error: 'bad frame' },
      ],
    });
    expect(partial.ocrStatus).toBe('partial');
  });

  it('persistOcrPagesTx и markOcrJobFailedTx пропускают устаревший v1 при v2 в БД и чистят кэш при infected', async () => {
    const txMarker = { __tx: 'v-race' };
    const pagesRepo = {
      lockFile: vi.fn(async () => ({ version: 2, deletedAt: null, scanStatus: 'clean' })),
      upsertPages: vi.fn(async () => undefined),
      findByFileVersion: vi.fn(async () => []),
      saveExtractSummary: vi.fn(async () => undefined),
      deleteAllByFileIds: vi.fn(async () => 1),
      markPagesFailed: vi.fn(async () => undefined),
      markExtractFailed: vi.fn(async () => undefined),
    };
    const eventBus = { emit: vi.fn(async () => undefined) };
    const deps = {
      pagesRepo: pagesRepo as never,
      accessRegistry: { isTextDenied: vi.fn(async () => false) } as never,
      txRunner: { run: async (fn: (tx: unknown) => Promise<void>) => fn(txMarker) } as never,
      eventBus: eventBus as never,
    };

    // Задача v1 пришла после обновления файла до v2: не перезаписываем v2, не чистим v2 и не эмитим событие.
    const persisted = await persistOcrPagesTx(deps, {
      file: { id: 'f-ver', version: 1 },
      kind: 'pdf',
      totalPages: 1,
      pages: [{ page: 1, text: 'Текст v1', source: 'ocr', confidence: 0.9, ocrStatus: 'ready' }],
      contentSha256: 'sha-v1',
      emitEvent: true,
    });
    expect(persisted).toBe(false);
    expect(pagesRepo.upsertPages).not.toHaveBeenCalled();
    expect(pagesRepo.saveExtractSummary).not.toHaveBeenCalled();
    expect(pagesRepo.deleteAllByFileIds).not.toHaveBeenCalled();
    expect(eventBus.emit).not.toHaveBeenCalled();

    // Упавшая задача v1 не портит сводку v2.
    await markOcrJobFailedTx(
      deps,
      {
        kind: 'chunk',
        fileId: 'f-ver',
        version: 1,
        fileKind: 'pdf',
        pages: [1],
        sourceKind: 'letter',
        contentSha256: 'sha-v1',
      },
      'Timeout',
    );
    expect(pagesRepo.markPagesFailed).not.toHaveBeenCalled();
    expect(pagesRepo.markExtractFailed).not.toHaveBeenCalled();

    // Заражённый файл (scanStatus === 'infected') сносит кэш и выходит без события.
    pagesRepo.lockFile.mockResolvedValueOnce({
      version: 1,
      deletedAt: null,
      scanStatus: 'infected',
    });
    const persistedInfected = await persistOcrPagesTx(deps, {
      file: { id: 'f-inf', version: 1 },
      kind: 'pdf',
      totalPages: 1,
      pages: [{ page: 1, text: 'Текст', source: 'ocr', confidence: 0.9, ocrStatus: 'ready' }],
      contentSha256: 'sha-inf',
      emitEvent: true,
    });
    expect(persistedInfected).toBe(false);
    expect(pagesRepo.deleteAllByFileIds).toHaveBeenCalledWith(['f-inf'], txMarker);
    expect(pagesRepo.upsertPages).not.toHaveBeenCalled();
    expect(eventBus.emit).not.toHaveBeenCalled();
  });

  it('markOcrJobFailedTx на triage сохраняет partial/ready при наличии готовых страниц и ставит failed лишь без них', async () => {
    const txMarker = { __tx: 'triage-fail' };
    const pagesRepo = {
      lockFile: vi.fn(async () => ({ version: 2, deletedAt: null, scanStatus: 'clean' })),
      findByFileVersion: vi.fn(),
      findExtractMeta: vi.fn(async () => ({
        kind: 'image' as const,
        totalPages: 4,
        contentSha256: 'sha-tiff',
      })),
      saveExtractSummary: vi.fn(async () => undefined),
      markExtractFailed: vi.fn(async () => undefined),
      deleteAllByFileIds: vi.fn(async () => 0),
    };
    const deps = {
      pagesRepo: pagesRepo as never,
      accessRegistry: { isTextDenied: vi.fn(async () => false) } as never,
      txRunner: { run: async (fn: (tx: unknown) => Promise<void>) => fn(txMarker) } as never,
      eventBus: { emit: vi.fn(async () => undefined) } as never,
    };

    // 1. Повторный triage без явного version упал, но есть готовая страница → сохраняем partial и ocrError.
    pagesRepo.findByFileVersion.mockResolvedValueOnce([
      { page: 1, text: 'Распознанная стр 1', source: 'ocr', confidence: 0.92, ocrStatus: 'ready' },
      { page: 2, text: '', source: 'ocr', confidence: null, ocrStatus: 'failed' },
    ]);
    await markOcrJobFailedTx(
      deps,
      { kind: 'triage', fileId: 'f-partial', sourceKind: 'letter' },
      'S3 temporary timeout',
    );
    expect(pagesRepo.findByFileVersion).toHaveBeenCalledWith('f-partial', 2, txMarker);
    expect(pagesRepo.markExtractFailed).not.toHaveBeenCalled();
    expect(pagesRepo.saveExtractSummary).toHaveBeenCalledWith(
      expect.objectContaining({
        fileId: 'f-partial',
        version: 2,
        kind: 'image',
        totalPages: 4,
        contentSha256: 'sha-tiff',
        ocrStatus: 'partial',
        ocrError: 'S3 temporary timeout',
      }),
      txMarker,
    );

    // 2. Все существующие страницы ready → статус остаётся ready с фиксацией ocrError.
    pagesRepo.saveExtractSummary.mockClear();
    pagesRepo.findByFileVersion.mockResolvedValueOnce([
      { page: 1, text: 'Полный текст', source: 'ocr', confidence: 0.95, ocrStatus: 'ready' },
    ]);
    await markOcrJobFailedTx(
      deps,
      { kind: 'triage', fileId: 'f-ready', version: 2, sourceKind: 'letter' },
      'Transient retriage error',
    );
    expect(pagesRepo.markExtractFailed).not.toHaveBeenCalled();
    expect(pagesRepo.saveExtractSummary).toHaveBeenCalledWith(
      expect.objectContaining({ ocrStatus: 'ready', ocrError: 'Transient retriage error' }),
      txMarker,
    );

    // 3. Нет ни одной ready-страницы → безусловно помечаем failed с effectiveVersion.
    pagesRepo.findByFileVersion.mockResolvedValueOnce([]);
    await markOcrJobFailedTx(
      deps,
      { kind: 'triage', fileId: 'f-empty', sourceKind: 'letter' },
      'Corrupted PDF',
    );
    expect(pagesRepo.markExtractFailed).toHaveBeenCalledWith(
      'f-empty',
      'Corrupted PDF',
      2,
      txMarker,
    );
  });
});
