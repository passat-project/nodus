import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FILE_EVENTS } from '@nodus/contracts';

const extractAttachmentText = vi.hoisted(() => vi.fn());

vi.mock('../text/file-text.extractors.js', () => ({
  extractAttachmentText,
}));

import { getFileOcrConfig } from './file-ocr.config.js';
import { FileOcrService } from './file-ocr.service.js';

describe('FileOcrService', () => {
  const fileRow = {
    id: '11111111-1111-4111-8111-111111111111',
    ownerId: '22222222-2222-4222-8222-222222222222',
    bucket: 'nodus',
    key: 'files/letter.pdf',
    blobId: null as string | null,
    version: 1,
    name: 'letter.pdf',
    mime: 'application/pdf',
    size: 1024,
    scanStatus: 'clean',
    derivedFrom: null,
    deletedAt: null,
    createdAt: new Date(),
  };

  let ocr: {
    isAvailable: ReturnType<typeof vi.fn>;
    recognizeImage: ReturnType<typeof vi.fn>;
    recognizePdfPages: ReturnType<typeof vi.fn>;
    inspectPdfPages: ReturnType<typeof vi.fn>;
  };
  let files: { findById: ReturnType<typeof vi.fn>; findBlobSha256: ReturnType<typeof vi.fn> };
  let pagesRepo: {
    findReadyDuplicateBySha256: ReturnType<typeof vi.fn>;
    upsertPages: ReturnType<typeof vi.fn>;
    findByFileVersion: ReturnType<typeof vi.fn>;
    saveExtractSummary: ReturnType<typeof vi.fn>;
    deleteAllByFileIds: ReturnType<typeof vi.fn>;
    markExtractFailed: ReturnType<typeof vi.fn>;
    markPagesFailed: ReturnType<typeof vi.fn>;
    lockFile: ReturnType<typeof vi.fn>;
  };
  let driver: { get: ReturnType<typeof vi.fn> };
  let accessRegistry: { isTextDenied: ReturnType<typeof vi.fn> };
  let queue: { enqueueChunk: ReturnType<typeof vi.fn> };
  let txRunner: { run: ReturnType<typeof vi.fn> };
  let eventBus: { emit: ReturnType<typeof vi.fn> };
  let service: FileOcrService;

  beforeEach(() => {
    extractAttachmentText.mockReset();
    ocr = {
      isAvailable: vi.fn(() => true),
      recognizeImage: vi.fn(),
      recognizePdfPages: vi.fn(),
      inspectPdfPages: vi.fn(),
    };
    files = { findById: vi.fn(async () => fileRow), findBlobSha256: vi.fn(async () => null) };
    pagesRepo = {
      findReadyDuplicateBySha256: vi.fn(async () => null),
      upsertPages: vi.fn(async () => undefined),
      findByFileVersion: vi.fn(async () => []),
      saveExtractSummary: vi.fn(async () => undefined),
      deleteAllByFileIds: vi.fn(async () => 1),
      markExtractFailed: vi.fn(async () => undefined),
      markPagesFailed: vi.fn(async () => undefined),
      lockFile: vi.fn(async () => ({ version: 1, deletedAt: null, scanStatus: 'clean' })),
    };
    driver = { get: vi.fn(async () => Readable.from([Buffer.from('%PDF-1.7 test')])) };
    accessRegistry = { isTextDenied: vi.fn(async () => false) };
    queue = { enqueueChunk: vi.fn(async () => undefined) };
    txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) };
    eventBus = { emit: vi.fn(async () => undefined) };

    const logger = { setContext: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    service = new FileOcrService(
      getFileOcrConfig({
        OCR_PRIORITY_LETTER: '1',
        OCR_PRIORITY_DOCUMENT: '5',
        OCR_PRIORITY_TAIL: '10',
        OCR_FAST_TRACK_PAGES: '2',
        OCR_CHUNK_SIZE: '2',
      }),
      ocr as never,
      files as never,
      pagesRepo as never,
      driver as never,
      accessRegistry as never,
      queue as never,
      txRunner as never,
      eventBus as never,
      logger as never,
    );
  });

  it('ранний дедуп PDF по SHA-256 CAS-блоба копирует текст БЕЗ скачивания из SILO (#1504)', async () => {
    const casSha = 'd'.repeat(64);
    files.findById.mockResolvedValueOnce({
      ...fileRow,
      blobId: '00000000-0000-4000-8000-0000000000b1',
    });
    files.findBlobSha256.mockResolvedValueOnce(casSha);
    pagesRepo.findReadyDuplicateBySha256.mockResolvedValueOnce({
      fileId: 'donor-file',
      version: 1,
      kind: 'pdf',
      totalPages: 1,
      pages: [
        { page: 1, text: 'Готовый OCR', source: 'ocr', confidence: 0.95, ocrStatus: 'ready' },
      ],
    });

    await service.processTriage({
      kind: 'triage',
      fileId: fileRow.id,
      version: 1,
      sourceKind: 'document',
    });

    expect(driver.get).not.toHaveBeenCalled();
    expect(pagesRepo.findReadyDuplicateBySha256).toHaveBeenCalledWith(casSha, fileRow.id);
    expect(pagesRepo.upsertPages).toHaveBeenCalledTimes(1);
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      FILE_EVENTS.TEXT_EXTRACTED,
      expect.objectContaining({ fileId: fileRow.id }),
      expect.anything(),
    );
  });

  it('дедуплицирует одинаковый скан по SHA-256 без вызова OCR и эмитит file.text_extracted', async () => {
    pagesRepo.findReadyDuplicateBySha256.mockResolvedValueOnce({
      fileId: 'other-file',
      version: 1,
      kind: 'pdf',
      totalPages: 1,
      pages: [
        {
          page: 1,
          text: 'Распознанный договор',
          source: 'ocr',
          confidence: 0.96,
          ocrStatus: 'ready',
        },
      ],
    });

    await service.processTriage({
      kind: 'triage',
      fileId: fileRow.id,
      version: 1,
      sourceKind: 'letter',
    });

    expect(extractAttachmentText).not.toHaveBeenCalled();
    expect(queue.enqueueChunk).not.toHaveBeenCalled();
    expect(pagesRepo.upsertPages).toHaveBeenCalledOnce();
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      FILE_EVENTS.TEXT_EXTRACTED,
      expect.objectContaining({ fileId: fileRow.id, version: 1 }),
      expect.objectContaining({ aggregateType: 'file', aggregateId: fileRow.id }),
    );
  });

  it('гибридный PDF: цифровые сохраняет native, сканы/битый CMap ставит в Fast-Track (priority=1) и хвост (priority=10)', async () => {
    extractAttachmentText.mockResolvedValueOnce({
      kind: 'pdf',
      totalPages: 5,
      chars: 200,
      truncated: false,
      scannedPages: [2, 3, 4, 5],
      pages: [
        {
          page: 1,
          text: 'Республика Беларусь, г. Минск. Официальное письмо № 16-02/4941 от 08.06.2026.',
        },
        { page: 2, text: 'ȺȾɄɊɕɌȺȿ ȺɄɐɕəɇȿɊɇȺȿ ɌȺȼȺɊɕɋɌȼȺ' },
        { page: 3, text: '' },
        { page: 4, text: '' },
        { page: 5, text: '' },
      ],
    });

    await service.processTriage({
      kind: 'triage',
      fileId: fileRow.id,
      version: 1,
      sourceKind: 'letter',
    });

    // Страницы 2,3 ушли в Fast-Track с приоритетом письма (1); 4,5 — в хвост с приоритетом 10.
    expect(extractAttachmentText).toHaveBeenCalledWith(
      expect.any(Buffer),
      'pdf',
      undefined,
      expect.objectContaining({ timeoutMs: 90_000 }),
    );
    expect(queue.enqueueChunk).toHaveBeenCalledTimes(2);
    expect(queue.enqueueChunk).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ pages: [2, 3], fileKind: 'pdf' }),
      1,
    );
    expect(queue.enqueueChunk).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ pages: [4, 5], fileKind: 'pdf' }),
      10,
    );
  });

  it('соблюдает приватность ADR-0050: для конфиденциального письма удаляет кэш и не запускает OCR', async () => {
    accessRegistry.isTextDenied.mockResolvedValueOnce(true);

    await service.processTriage({
      kind: 'triage',
      fileId: fileRow.id,
      version: 1,
      sourceKind: 'letter',
    });

    expect(pagesRepo.deleteAllByFileIds).toHaveBeenCalledWith([fileRow.id]);
    expect(driver.get).not.toHaveBeenCalled();
    expect(queue.enqueueChunk).not.toHaveBeenCalled();
  });

  it('processChunk сохраняет готовые страницы и помечает сбойную страницу failed, не теряя остальные', async () => {
    ocr.recognizePdfPages.mockResolvedValueOnce({
      totalPages: 2,
      elapsedMs: 1200,
      pages: [
        {
          page: 1,
          text: 'Шифр 72-18П-ПТ Пожаротушение',
          confidence: 0.94,
          rotation: 0,
          error: null,
        },
        { page: 2, text: '', confidence: 0, rotation: 0, error: 'Corrupt page' },
      ],
    });
    pagesRepo.findByFileVersion.mockResolvedValueOnce([
      {
        page: 1,
        text: 'Шифр 72-18П-ПТ Пожаротушение',
        source: 'ocr',
        confidence: 0.94,
        ocrStatus: 'ready',
      },
      { page: 2, text: '', source: 'ocr', confidence: null, ocrStatus: 'failed' },
    ]);

    await service.processChunk({
      kind: 'chunk',
      fileId: fileRow.id,
      version: 1,
      fileKind: 'pdf',
      pages: [1, 2],
      sourceKind: 'letter',
      contentSha256: 'deadbeef',
    });

    expect(pagesRepo.lockFile).toHaveBeenCalledWith(fileRow.id, expect.anything());
    expect(pagesRepo.upsertPages).toHaveBeenCalledWith(
      fileRow.id,
      1,
      [
        {
          page: 1,
          text: 'Шифр 72-18П-ПТ Пожаротушение',
          source: 'ocr',
          confidence: 0.94,
          ocrStatus: 'ready',
        },
        { page: 2, text: '', source: 'ocr', confidence: null, ocrStatus: 'failed' },
      ],
      expect.anything(),
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      FILE_EVENTS.TEXT_EXTRACTED,
      expect.objectContaining({ fileId: fileRow.id, ocrStatus: 'partial', pagesReady: 1 }),
      expect.objectContaining({ aggregateType: 'file', aggregateId: fileRow.id }),
    );
  });

  it('processChunk сносит кэш, если письмо стало конфиденциальным во время долгого OCR', async () => {
    accessRegistry.isTextDenied.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    ocr.recognizePdfPages.mockResolvedValueOnce({
      totalPages: 1,
      elapsedMs: 900,
      pages: [{ page: 1, text: 'Секретный текст', confidence: 0.99, rotation: 0, error: null }],
    });

    await service.processChunk({
      kind: 'chunk',
      fileId: fileRow.id,
      version: 1,
      fileKind: 'pdf',
      pages: [1],
      sourceKind: 'letter',
      contentSha256: 'sha',
    });

    // Перепроверка ADR-0050 происходит под lockFile в той же tx (#1264).
    expect(pagesRepo.lockFile).toHaveBeenCalledWith(fileRow.id, expect.anything());
    expect(pagesRepo.deleteAllByFileIds).toHaveBeenCalledWith([fileRow.id], expect.anything());
    expect(pagesRepo.upsertPages).not.toHaveBeenCalled();
    expect(eventBus.emit).not.toHaveBeenCalled();
  });

  it('markFailed для chunk переводит только упавшие страницы в failed и сохраняет готовые', async () => {
    pagesRepo.findByFileVersion.mockResolvedValueOnce([
      { page: 1, text: 'Готовая шапка', source: 'ocr', confidence: 0.96, ocrStatus: 'ready' },
      { page: 2, text: '', source: 'ocr', confidence: null, ocrStatus: 'failed' },
    ]);

    await service.markFailed(
      {
        kind: 'chunk',
        fileId: fileRow.id,
        version: 1,
        fileKind: 'pdf',
        pages: [2],
        sourceKind: 'letter',
        contentSha256: 'sha',
      },
      'OCR worker timeout',
    );

    expect(pagesRepo.lockFile).toHaveBeenCalledWith(fileRow.id, expect.anything());
    expect(pagesRepo.markPagesFailed).toHaveBeenCalledWith(fileRow.id, 1, [2], expect.anything());
    expect(pagesRepo.saveExtractSummary).toHaveBeenCalledWith(
      expect.objectContaining({ ocrStatus: 'partial', ocrError: 'OCR worker timeout' }),
      expect.anything(),
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      FILE_EVENTS.TEXT_EXTRACTED,
      expect.objectContaining({ fileId: fileRow.id, ocrStatus: 'partial' }),
      expect.objectContaining({ aggregateType: 'file', aggregateId: fileRow.id }),
    );
  });

  it('markFailed для triage помечает ошибку под lockFile с передачей tx и версией файла', async () => {
    pagesRepo.lockFile.mockResolvedValueOnce({ version: 2, deletedAt: null, scanStatus: 'clean' });
    await service.markFailed(
      { kind: 'triage', fileId: fileRow.id, version: 2, sourceKind: 'letter' },
      'Corrupt PDF',
    );
    expect(pagesRepo.lockFile).toHaveBeenCalledWith(fileRow.id, expect.anything());
    expect(pagesRepo.markExtractFailed).toHaveBeenCalledWith(
      fileRow.id,
      'Corrupt PDF',
      2,
      expect.anything(),
    );
  });
});
