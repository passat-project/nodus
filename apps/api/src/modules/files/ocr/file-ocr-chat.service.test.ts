import { Readable } from 'node:stream';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FILE_EVENTS } from '@nodus/contracts';

import { getFileOcrConfig } from './file-ocr.config.js';
import { FileOcrService } from './file-ocr.service.js';

const FILE_ID = '11111111-1111-4111-8111-111111111111';

describe('FileOcrService: 2-ступенчатая фильтрация chat_image (#1250)', () => {
  const fileRow = {
    id: FILE_ID,
    ownerId: 'u1',
    bucket: 'nodus-files',
    key: 'files/shot',
    version: 1,
    name: 'meme.png',
    mime: 'image/png',
    size: 40_000,
    scanStatus: 'clean',
    derivedFrom: null,
  };

  let ocr: {
    isAvailable: ReturnType<typeof vi.fn>;
    recognizeImage: ReturnType<typeof vi.fn>;
    recognizePdfPages: ReturnType<typeof vi.fn>;
  };
  let files: { findById: ReturnType<typeof vi.fn> };
  let pagesRepo: {
    findReadyDuplicateBySha256: ReturnType<typeof vi.fn>;
    lockFile: ReturnType<typeof vi.fn>;
    upsertPages: ReturnType<typeof vi.fn>;
    findByFileVersion: ReturnType<typeof vi.fn>;
    saveExtractSummary: ReturnType<typeof vi.fn>;
    deleteAllByFileIds: ReturnType<typeof vi.fn>;
    markPagesFailed: ReturnType<typeof vi.fn>;
    markExtractFailed: ReturnType<typeof vi.fn>;
  };
  let driver: { get: ReturnType<typeof vi.fn> };
  let accessRegistry: { isTextDenied: ReturnType<typeof vi.fn> };
  let queue: { enqueueChunk: ReturnType<typeof vi.fn> };
  let txRunner: { run: ReturnType<typeof vi.fn> };
  let eventBus: { emit: ReturnType<typeof vi.fn> };
  let service: FileOcrService;

  beforeEach(() => {
    ocr = {
      isAvailable: vi.fn(() => true),
      recognizeImage: vi.fn(),
      recognizePdfPages: vi.fn(),
    };
    files = { findById: vi.fn(async () => fileRow) };
    pagesRepo = {
      findReadyDuplicateBySha256: vi.fn(async () => null),
      lockFile: vi.fn(async () => ({ version: 1, deletedAt: null, scanStatus: 'clean' })),
      upsertPages: vi.fn(async () => undefined),
      findByFileVersion: vi.fn(async () => []),
      saveExtractSummary: vi.fn(async () => undefined),
      deleteAllByFileIds: vi.fn(async () => 1),
      markPagesFailed: vi.fn(async () => undefined),
      markExtractFailed: vi.fn(async () => undefined),
    };
    driver = { get: vi.fn(async () => Readable.from([Buffer.from('img-bytes')])) };
    accessRegistry = { isTextDenied: vi.fn(async () => false) };
    queue = { enqueueChunk: vi.fn(async () => undefined) };
    txRunner = { run: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb({ tx: true })) };
    eventBus = { emit: vi.fn(async () => undefined) };
    const logger = { setContext: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    service = new FileOcrService(
      getFileOcrConfig(),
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

  it('processChunk для chat_image передаёт prefilter=true и переводит мем в skipped без события', async () => {
    ocr.recognizeImage.mockResolvedValueOnce({
      totalPages: 1,
      elapsedMs: 110,
      pages: [{ page: 1, text: 'Мем', confidence: 0.92, rotation: 0, error: null }],
    });
    pagesRepo.findByFileVersion.mockResolvedValueOnce([
      { page: 1, text: '', source: 'ocr', confidence: null, ocrStatus: 'skipped' },
    ]);

    await service.processChunk({
      kind: 'chunk',
      fileId: fileRow.id,
      version: 1,
      fileKind: 'image',
      pages: [1],
      sourceKind: 'chat_image',
      contentSha256: 'sha-meme',
    });

    expect(ocr.recognizeImage).toHaveBeenCalledWith(
      expect.objectContaining({ filename: 'meme.png', prefilter: true }),
    );
    expect(pagesRepo.upsertPages).toHaveBeenCalledWith(
      fileRow.id,
      1,
      [{ page: 1, text: '', source: 'ocr', confidence: null, ocrStatus: 'skipped' }],
      expect.anything(),
    );
    expect(pagesRepo.saveExtractSummary).toHaveBeenCalledWith(
      expect.objectContaining({ ocrStatus: 'skipped', chars: 0 }),
      expect.anything(),
    );
    expect(eventBus.emit).not.toHaveBeenCalled();
  });

  it('processChunk для chat_image пропускает скриншот договора в ready и публикует file.text_extracted', async () => {
    const docText = 'Договор подряда на проектирование корпуса № 4 от 12.11.2026';
    ocr.recognizeImage.mockResolvedValueOnce({
      totalPages: 1,
      elapsedMs: 150,
      pages: [{ page: 1, text: docText, confidence: 0.94, rotation: 0, error: null }],
    });
    pagesRepo.findByFileVersion.mockResolvedValueOnce([
      { page: 1, text: docText, source: 'ocr', confidence: 0.94, ocrStatus: 'ready' },
    ]);

    await service.processChunk({
      kind: 'chunk',
      fileId: fileRow.id,
      version: 1,
      fileKind: 'image',
      pages: [1],
      sourceKind: 'chat_image',
      contentSha256: 'sha-doc',
    });

    expect(pagesRepo.saveExtractSummary).toHaveBeenCalledWith(
      expect.objectContaining({ ocrStatus: 'ready' }),
      expect.anything(),
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      FILE_EVENTS.TEXT_EXTRACTED,
      expect.objectContaining({ fileId: fileRow.id, ocrStatus: 'ready', pagesReady: 1 }),
      expect.anything(),
    );
  });

  it('processTriage для мелкой картинки chat_image (< 15 КБ) сразу сохраняет skipped без постановки chunk', async () => {
    const tinyPng = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(64),
    ]);
    files.findById.mockResolvedValueOnce({
      ...fileRow,
      name: 'icon.png',
      mime: 'image/png',
      size: tinyPng.length,
    });
    driver.get.mockResolvedValueOnce(Readable.from([tinyPng]));

    await service.processTriage({
      kind: 'triage',
      fileId: fileRow.id,
      version: 1,
      sourceKind: 'chat_image',
    });

    expect(queue.enqueueChunk).not.toHaveBeenCalled();
    expect(pagesRepo.saveExtractSummary).toHaveBeenCalledWith(
      expect.objectContaining({ ocrStatus: 'skipped' }),
      expect.anything(),
    );
  });
});
