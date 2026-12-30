import { Readable } from 'node:stream';

import { describe, expect, it, vi } from 'vitest';

import { getFileOcrConfig } from './file-ocr.config.js';
import { FileOcrAutonomyRepository } from './file-ocr-autonomy.repository.js';
import {
  FileOcrAutonomySweeper,
  mapUsageToOcrSourceKind,
  OCR_SWEEP_LOW_WATERMARK,
  OCR_SWEEP_MAX_TOTAL_QUEUE,
} from './file-ocr-autonomy.sweeper.js';
import { FileOcrService } from './file-ocr.service.js';

const mockLogger = { setContext: vi.fn(), info: vi.fn(), warn: vi.fn() };

describe('FileOcrAutonomySweeper и потоковая ветка FileOcrService (#1899)', () => {
  it('корректно сопоставляет source+category с OcrSourceKind', () => {
    expect(mapUsageToOcrSourceKind('letter', 'doc')).toBe('letter');
    expect(mapUsageToOcrSourceKind('kb', 'doc')).toBe('document');
    expect(mapUsageToOcrSourceKind('task', 'image')).toBe('document');
    expect(mapUsageToOcrSourceKind('direct_chat', 'image')).toBe('chat_image');
    expect(mapUsageToOcrSourceKind('group_chat', 'doc')).toBe('chat_doc');
  });

  it('пропускает цикл при заполненной очереди (>= 200) и добирает пачку при низкой нагрузке', async () => {
    const repository = {
      findCandidates: vi.fn(async () => [
        { fileId: 'f-1', version: 1, source: 'letter', category: 'doc' },
        { fileId: 'f-2', version: 2, source: 'group_chat', category: 'image' },
      ]),
    };
    const queue = {
      getPendingCount: vi.fn(async () => OCR_SWEEP_LOW_WATERMARK),
      enqueueTriage: vi.fn(async () => true),
    };
    const config = { maxFileBytes: 524_288_000, chatEnabled: true };
    const sweeper = new FileOcrAutonomySweeper(
      config as never,
      repository as never,
      queue as never,
      mockLogger as never,
      { isAvailable: () => true } as never,
    );

    expect(await sweeper.sweepOnce()).toBe(0);
    expect(repository.findCandidates).not.toHaveBeenCalled();

    // Fail-closed: при null от Redis свипер пропускает SQL.
    queue.getPendingCount.mockResolvedValueOnce(null as never);
    expect(await sweeper.sweepOnce()).toBe(0);
    expect(repository.findCandidates).not.toHaveBeenCalled();

    queue.getPendingCount.mockResolvedValueOnce(12);
    expect(await sweeper.sweepOnce()).toBe(2);
    expect(queue.enqueueTriage).toHaveBeenNthCalledWith(1, 'f-1', 'letter', 1);
    expect(queue.enqueueTriage).toHaveBeenNthCalledWith(2, 'f-2', 'chat_image', 2);

    const noChatSweeper = new FileOcrAutonomySweeper(
      { maxFileBytes: 524_288_000, chatEnabled: false } as never,
      repository as never,
      queue as never,
      mockLogger as never,
      { isAvailable: () => true } as never,
    );
    queue.getPendingCount.mockResolvedValueOnce(0);
    await noChatSweeper.sweepOnce();
    expect(repository.findCandidates).toHaveBeenLastCalledWith(
      expect.objectContaining({ allowedSources: ['letter', 'kb', 'task', 'project'] }),
    );

    queue.getPendingCount.mockResolvedValueOnce(0);
    repository.findCandidates.mockRejectedValueOnce(new Error('pg busy'));
    expect(await sweeper.sweepOnce()).toBe(0);
    expect(mockLogger.warn).toHaveBeenCalled();
  });

  it('при длинном хвосте картинок чата (>= 200) добирает приоритетные документы писем/БЗ/задач/проектов поверх хвоста (#1941)', async () => {
    const repository = {
      findCandidates: vi.fn(async () => [
        { fileId: 'doc-1', version: 1, source: 'task', category: 'pdf_cad' },
        { fileId: 'doc-2', version: 1, source: 'project', category: 'office' },
      ]),
    };
    const queue = {
      getPendingCount: vi.fn(async () => 110_000),
      getPendingCountForPriorities: vi.fn(async () => 150),
      enqueueTriage: vi.fn(async () => undefined),
    };
    const sweeper = new FileOcrAutonomySweeper(
      {
        maxFileBytes: 524_288_000,
        chatEnabled: true,
        priorities: { letter: 1, document: 5, chatDoc: 8, tail: 10, chatImage: 20 },
      } as never,
      repository as never,
      queue as never,
      mockLogger as never,
      { isAvailable: () => true } as never,
    );

    // Высокоприоритетных 150 < 200 → добирает до 50 (200 - 150) строго из деловых источников.
    // В полосу backpressure включён и `tail` (10), чтобы хвостовые чанки PDF не голодали и не копились.
    expect(await sweeper.sweepOnce()).toBe(2);
    expect(queue.getPendingCountForPriorities).toHaveBeenCalledWith([1, 5, 10]);
    expect(repository.findCandidates).toHaveBeenCalledWith(
      expect.objectContaining({
        allowedSources: ['letter', 'kb', 'task', 'project'],
        limit: 50,
      }),
    );

    // Если в высокоприоритетной полосе уже >= 200 или Redis вернул null — пропускает SQL.
    repository.findCandidates.mockClear();
    queue.getPendingCountForPriorities.mockResolvedValueOnce(OCR_SWEEP_LOW_WATERMARK);
    expect(await sweeper.sweepOnce()).toBe(0);
    expect(repository.findCandidates).not.toHaveBeenCalled();

    queue.getPendingCountForPriorities.mockResolvedValueOnce(null as never);
    expect(await sweeper.sweepOnce()).toBe(0);
    expect(repository.findCandidates).not.toHaveBeenCalled();

    // Предохранитель Redis: при общей глубине >= 150 000 не ставит даже приоритетные.
    queue.getPendingCount.mockResolvedValueOnce(OCR_SWEEP_MAX_TOTAL_QUEUE);
    expect(await sweeper.sweepOnce()).toBe(0);
    expect(repository.findCandidates).not.toHaveBeenCalled();
  });

  it('onModuleInit планирует/очищает таймеры, уважает OCR_AUTO_BACKFILL_ENABLED=false и FileOcrAutonomyRepository', async () => {
    const queryRaw = vi.fn(async () => [
      { file_id: 'f-9', version: 3, source: 'letter', category: 'doc' },
    ]);
    const repo = new FileOcrAutonomyRepository({ $queryRaw: queryRaw } as never);
    expect(
      await repo.findCandidates({ maxFileBytes: 1000, allowedSources: [], limit: 10 }),
    ).toEqual([]);
    expect(
      await repo.findCandidates({ maxFileBytes: 1000, allowedSources: ['letter'], limit: 10 }),
    ).toEqual([{ fileId: 'f-9', version: 3, source: 'letter', category: 'doc' }]);

    vi.useFakeTimers();
    const prevEnv = process.env.OCR_AUTO_BACKFILL_ENABLED;
    try {
      const queue = {
        getPendingCount: vi.fn(async () => 0),
        enqueueTriage: vi.fn(async () => true),
      };
      const sweeper = new FileOcrAutonomySweeper(
        { maxFileBytes: 524_288_000, chatEnabled: true } as never,
        repo,
        queue as never,
        mockLogger as never,
        { isAvailable: () => true } as never,
      );
      process.env.OCR_AUTO_BACKFILL_ENABLED = 'false';
      sweeper.onModuleInit();
      await vi.advanceTimersByTimeAsync(150_000);
      expect(queue.getPendingCount).not.toHaveBeenCalled();

      delete process.env.OCR_AUTO_BACKFILL_ENABLED;
      sweeper.onModuleInit();
      await vi.advanceTimersByTimeAsync(125_000);
      expect(queue.enqueueTriage).toHaveBeenCalledWith('f-9', 'letter', 3);
      sweeper.onModuleDestroy();
    } finally {
      if (prevEnv === undefined) delete process.env.OCR_AUTO_BACKFILL_ENABLED;
      else process.env.OCR_AUTO_BACKFILL_ENABLED = prevEnv;
      vi.useRealTimers();
    }
  });

  it('FileOcrService.processTriage маршрутизирует PDF > 50 МБ через потоковый runLargePdfTriageFlow', async () => {
    const bigFile = {
      id: '33333333-3333-4333-8333-333333333333',
      ownerId: '22222222-2222-4222-8222-222222222222',
      bucket: 'nodus',
      key: 'files/huge.pdf',
      version: 1,
      name: 'huge.pdf',
      mime: 'application/pdf',
      size: 65 * 1024 * 1024,
      scanStatus: 'clean',
      derivedFrom: null,
      deletedAt: null,
      createdAt: new Date(),
    };
    const ocr = {
      isAvailable: () => true,
      recognizeImage: vi.fn(),
      recognizePdfPages: vi.fn(),
      extractPdfText: vi.fn(async () => ({
        totalPages: 2,
        elapsedMs: 30,
        pages: [
          { page: 1, text: '' },
          { page: 2, text: '' },
        ],
      })),
    };
    const pagesRepo = {
      findReadyDuplicatesBySha256: vi.fn(async () => []),
      upsertPages: vi.fn(async () => undefined),
      findByFileVersion: vi.fn(async () => []),
      saveExtractSummary: vi.fn(async () => undefined),
      deleteAllByFileIds: vi.fn(async () => 0),
      markExtractFailed: vi.fn(async () => undefined),
      lockFile: vi.fn(async () => ({ version: 1, deletedAt: null, scanStatus: 'clean' })),
    };
    const queue = { enqueueChunk: vi.fn(async () => undefined) };
    const service = new FileOcrService(
      getFileOcrConfig({}),
      ocr as never,
      { findById: vi.fn(async () => bigFile) } as never,
      pagesRepo as never,
      { get: vi.fn(async () => Readable.from([Buffer.from('%PDF-1.7\nlarge')])) } as never,
      { isTextDenied: vi.fn(async () => false) } as never,
      queue as never,
      { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) } as never,
      { emit: vi.fn(async () => undefined) } as never,
      mockLogger as never,
    );

    await service.processTriage({
      kind: 'triage',
      fileId: bigFile.id,
      version: 1,
      sourceKind: 'document',
    });
    expect(ocr.extractPdfText).toHaveBeenCalledOnce();
    expect(queue.enqueueChunk).toHaveBeenCalledOnce();

    // Крупный не-PDF (image > 120 МБ) отклоняется терминальной ошибкой без буферизации в RAM V8.
    const hugeImage = {
      ...bigFile,
      id: '44444444-4444-4444-8444-444444444444',
      name: 'huge.tiff',
      mime: 'image/tiff',
      size: 200 * 1024 * 1024,
    };
    const imgService = new FileOcrService(
      getFileOcrConfig({}),
      ocr as never,
      { findById: vi.fn(async () => hugeImage) } as never,
      pagesRepo as never,
      { get: vi.fn() } as never,
      { isTextDenied: vi.fn(async () => false) } as never,
      queue as never,
      { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) } as never,
      { emit: vi.fn(async () => undefined) } as never,
      mockLogger as never,
    );
    await imgService.processTriage({
      kind: 'triage',
      fileId: hugeImage.id,
      version: 1,
      sourceKind: 'document',
    });
    expect(pagesRepo.markExtractFailed).toHaveBeenCalledWith(
      hugeImage.id,
      'FILE_TEXT_TOO_LARGE',
      1,
      expect.anything(),
    );
  });
});
