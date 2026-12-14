import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FILE_EVENTS } from '@nodus/contracts';

const extractAttachmentText = vi.hoisted(() => vi.fn());

vi.mock('../text/file-text.extractors.js', () => ({
  extractAttachmentText,
}));

import { getFileOcrConfig } from './file-ocr.config.js';
import { FileOcrService } from './file-ocr.service.js';

/** Тесты дедупликации OCR по SHA-256 (ранний CAS-дедуп #1504 и пост-дедуп). */
describe('FileOcrService — дедупликация по SHA-256 (#1504)', () => {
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

  let files: { findById: ReturnType<typeof vi.fn>; findBlobSha256: ReturnType<typeof vi.fn> };
  let pagesRepo: {
    findReadyDuplicatesBySha256: ReturnType<typeof vi.fn>;
    upsertPages: ReturnType<typeof vi.fn>;
    findByFileVersion: ReturnType<typeof vi.fn>;
    saveExtractSummary: ReturnType<typeof vi.fn>;
    deleteAllByFileIds: ReturnType<typeof vi.fn>;
    markExtractFailed: ReturnType<typeof vi.fn>;
    markPagesFailed: ReturnType<typeof vi.fn>;
    lockFile: ReturnType<typeof vi.fn>;
  };
  let driver: { get: ReturnType<typeof vi.fn> };
  let accessRegistry: { isTextDenied: ReturnType<typeof vi.fn<(id: string) => Promise<boolean>>> };
  let queue: { enqueueChunk: ReturnType<typeof vi.fn> };
  let eventBus: { emit: ReturnType<typeof vi.fn> };
  let service: FileOcrService;

  beforeEach(() => {
    extractAttachmentText.mockReset();
    files = { findById: vi.fn(async () => fileRow), findBlobSha256: vi.fn(async () => null) };
    pagesRepo = {
      findReadyDuplicatesBySha256: vi.fn(async () => []),
      upsertPages: vi.fn(async () => undefined),
      findByFileVersion: vi.fn(async () => []),
      saveExtractSummary: vi.fn(async () => undefined),
      deleteAllByFileIds: vi.fn(async () => 1),
      markExtractFailed: vi.fn(async () => undefined),
      markPagesFailed: vi.fn(async () => undefined),
      lockFile: vi.fn(async () => ({ version: 1, deletedAt: null, scanStatus: 'clean' })),
    };
    driver = { get: vi.fn(async () => Readable.from([Buffer.from('%PDF-1.7 test')])) };
    accessRegistry = { isTextDenied: vi.fn<(id: string) => Promise<boolean>>(async () => false) };
    queue = { enqueueChunk: vi.fn(async () => undefined) };
    eventBus = { emit: vi.fn(async () => undefined) };
    const logger = { setContext: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    service = new FileOcrService(
      getFileOcrConfig({}),
      { isAvailable: vi.fn(() => true) } as never,
      files as never,
      pagesRepo as never,
      driver as never,
      accessRegistry as never,
      queue as never,
      { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) } as never,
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
    pagesRepo.findReadyDuplicatesBySha256.mockResolvedValueOnce([
      {
        fileId: 'donor-file',
        version: 1,
        kind: 'pdf',
        totalPages: 1,
        pages: [
          { page: 1, text: 'Готовый OCR', source: 'ocr', confidence: 0.95, ocrStatus: 'ready' },
        ],
      },
    ]);

    await service.processTriage({
      kind: 'triage',
      fileId: fileRow.id,
      version: 1,
      sourceKind: 'document',
    });

    expect(driver.get).not.toHaveBeenCalled();
    expect(pagesRepo.findReadyDuplicatesBySha256).toHaveBeenCalledWith(
      casSha,
      fileRow.id,
      'pdf',
      5,
    );
    expect(accessRegistry.isTextDenied).toHaveBeenCalledWith('donor-file');
    expect(pagesRepo.upsertPages).toHaveBeenCalledTimes(1);
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      FILE_EVENTS.TEXT_EXTRACTED,
      expect.objectContaining({ fileId: fileRow.id }),
      expect.anything(),
    );
  });

  it('пропускает конфиденциального донора (isTextDenied=true) и берёт следующего открытого (ADR-0050)', async () => {
    const casSha = 'e'.repeat(64);
    files.findById.mockResolvedValueOnce({
      ...fileRow,
      blobId: '00000000-0000-4000-8000-0000000000b2',
    });
    files.findBlobSha256.mockResolvedValueOnce(casSha);
    pagesRepo.findReadyDuplicatesBySha256.mockResolvedValueOnce([
      {
        fileId: 'secret-donor',
        version: 1,
        kind: 'pdf',
        totalPages: 1,
        pages: [{ page: 1, text: 'Секрет', source: 'ocr', confidence: 0.99, ocrStatus: 'ready' }],
      },
      {
        fileId: 'public-donor',
        version: 1,
        kind: 'pdf',
        totalPages: 1,
        pages: [{ page: 1, text: 'Открытый', source: 'ocr', confidence: 0.95, ocrStatus: 'ready' }],
      },
    ]);
    accessRegistry.isTextDenied.mockImplementation((id: string) =>
      Promise.resolve(id === 'secret-donor'),
    );

    await service.processTriage({
      kind: 'triage',
      fileId: fileRow.id,
      version: 1,
      sourceKind: 'document',
    });

    expect(driver.get).not.toHaveBeenCalled();
    expect(pagesRepo.upsertPages).toHaveBeenCalledWith(
      fileRow.id,
      1,
      [expect.objectContaining({ text: 'Открытый' })],
      expect.anything(),
    );
  });

  it('дедуплицирует одинаковый скан по SHA-256 без вызова OCR и эмитит file.text_extracted', async () => {
    pagesRepo.findReadyDuplicatesBySha256.mockResolvedValueOnce([
      {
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
      },
    ]);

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
});
