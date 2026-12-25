import { Readable } from 'node:stream';

import { beforeEach, describe, expect, it, vi } from 'vitest';

const extractAttachmentText = vi.hoisted(() => vi.fn());

vi.mock('../text/file-text.extractors.js', () => ({
  extractAttachmentText,
}));

import { OcrHttpError } from '../../../core/ocr/http-rapid-ocr.provider.js';
import { FileTextError } from '../text/file-text.config.js';
import { getFileOcrConfig } from './file-ocr.config.js';
import { isTerminalOcrError } from './file-ocr-pdf-triage.js';
import { FileOcrService } from './file-ocr.service.js';

/**
 * Тесты fallback-сценария PDF-triage через `OcrProvider.inspectPdfPages`:
 * когда нативный PDF.js в worker-потоке падает по таймауту (90 с) или OOM на
 * тяжёлом скане (до 84 МБ), сервис запрашивает число страниц у `pypdfium2`
 * (`/v1/ocr/pdf-info`), ограничивает до `config.maxPages` и ставит страницы
 * `1..cappedPages` напрямую в очередь OCR.
 */
describe('FileOcrService: fallback PDF-triage через inspectPdfPages', () => {
  const fileRow = {
    id: '11111111-1111-4111-8111-111111111111',
    ownerId: '22222222-2222-4222-8222-222222222222',
    bucket: 'nodus',
    key: 'files/heavy-scan.pdf',
    version: 1,
    name: 'heavy-scan.pdf',
    mime: 'application/pdf',
    // В пределах порога буферного PDF.js-разбора (<= 50 МБ); крупнее 50 МБ идут потоково (#1899).
    size: 40 * 1024 * 1024,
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
  let files: { findById: ReturnType<typeof vi.fn> };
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
  let accessRegistry: { isTextDenied: ReturnType<typeof vi.fn> };
  let driver: { get: ReturnType<typeof vi.fn> };
  let queue: { enqueueChunk: ReturnType<typeof vi.fn> };
  let service: FileOcrService;

  beforeEach(() => {
    extractAttachmentText.mockReset();
    ocr = {
      isAvailable: vi.fn(() => true),
      recognizeImage: vi.fn(),
      recognizePdfPages: vi.fn(),
      inspectPdfPages: vi.fn(),
    };
    files = { findById: vi.fn(async () => fileRow) };
    pagesRepo = {
      findReadyDuplicatesBySha256: vi.fn(async () => []),
      upsertPages: vi.fn(async () => undefined),
      findByFileVersion: vi.fn(async () => []),
      saveExtractSummary: vi.fn(async () => undefined),
      deleteAllByFileIds: vi.fn(async () => 0),
      markExtractFailed: vi.fn(async () => undefined),
      markPagesFailed: vi.fn(async () => undefined),
      lockFile: vi.fn(async () => ({ version: 1, deletedAt: null, scanStatus: 'clean' })),
    };
    accessRegistry = { isTextDenied: vi.fn(async () => false) };
    driver = { get: vi.fn(async () => Readable.from([Buffer.from('%PDF-1.7 heavy')])) };
    queue = { enqueueChunk: vi.fn(async () => undefined) };
    service = new FileOcrService(
      getFileOcrConfig({
        OCR_PRIORITY_LETTER: '1',
        OCR_PRIORITY_TAIL: '10',
        OCR_FAST_TRACK_PAGES: '2',
        OCR_CHUNK_SIZE: '2',
        OCR_MAX_PAGES: '100',
      }),
      ocr as never,
      files as never,
      pagesRepo as never,
      driver as never,
      accessRegistry as never,
      queue as never,
      { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) } as never,
      { emit: vi.fn(async () => undefined) } as never,
      { setContext: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
    );
  });

  it('при таймауте/OOM нативного разбора PDF запрашивает inspectPdfPages и ставит 1..cappedPages в OCR', async () => {
    extractAttachmentText.mockRejectedValueOnce(new Error('FILE_TEXT_TIMEOUT'));
    ocr.inspectPdfPages.mockResolvedValueOnce(150);

    await service.processTriage({
      kind: 'triage',
      fileId: fileRow.id,
      version: 1,
      sourceKind: 'letter',
    });

    expect(extractAttachmentText).toHaveBeenCalledWith(
      expect.any(Buffer),
      'pdf',
      undefined,
      expect.objectContaining({ maxPages: 100, timeoutMs: 90_000 }),
    );
    expect(ocr.inspectPdfPages).toHaveBeenCalledWith({
      buffer: expect.any(Buffer),
      fileName: fileRow.name,
    });
    // Потолок maxPages=100: Fast-Track [1,2] (priority=1) + 49 пачек хвоста по 2 стр. (priority=10).
    expect(queue.enqueueChunk).toHaveBeenCalledTimes(50);
    expect(queue.enqueueChunk).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ pages: [1, 2], fileKind: 'pdf' }),
      1,
      { throwOnError: true },
    );
    expect(queue.enqueueChunk).toHaveBeenNthCalledWith(
      50,
      expect.objectContaining({ pages: [99, 100], fileKind: 'pdf' }),
      10,
      { throwOnError: true },
    );
    expect(pagesRepo.saveExtractSummary).toHaveBeenCalledWith(
      expect.objectContaining({ totalPages: 150, ocrStatus: 'pending' }),
      expect.anything(),
    );
  });

  it('при inspectPdfPages === 0 или отсутствии сигнатуры %PDF- сразу маркирует failed без ретраев BullMQ', async () => {
    extractAttachmentText.mockRejectedValueOnce(new FileTextError('FILE_TEXT_INVALID'));
    ocr.inspectPdfPages.mockResolvedValueOnce(0);
    await expect(
      service.processTriage({
        kind: 'triage',
        fileId: fileRow.id,
        version: 1,
        sourceKind: 'letter',
      }),
    ).resolves.toBeUndefined();
    expect(pagesRepo.markExtractFailed).toHaveBeenCalledWith(
      fileRow.id,
      'FILE_TEXT_INVALID',
      1,
      expect.anything(),
    );
    expect(queue.enqueueChunk).not.toHaveBeenCalled();

    pagesRepo.markExtractFailed.mockClear();
    extractAttachmentText.mockClear();
    ocr.inspectPdfPages.mockClear();
    driver.get.mockResolvedValueOnce(Readable.from([Buffer.from('not-a-pdf-file')]));
    await expect(
      service.processTriage({
        kind: 'triage',
        fileId: fileRow.id,
        version: 1,
        sourceKind: 'letter',
      }),
    ).resolves.toBeUndefined();
    expect(extractAttachmentText).not.toHaveBeenCalled();
    expect(ocr.inspectPdfPages).not.toHaveBeenCalled();
    expect(pagesRepo.markExtractFailed).toHaveBeenCalledWith(
      fileRow.id,
      'FILE_TEXT_INVALID',
      1,
      expect.anything(),
    );
  });

  it('isTerminalOcrError отличает терминальные 400/413/422 и коды формата/ZIP-бомб от ретраемых 5xx/таймаутов', () => {
    expect(isTerminalOcrError(new OcrHttpError(400))).toBe(true);
    expect(isTerminalOcrError(new OcrHttpError(413))).toBe(true);
    expect(isTerminalOcrError(new OcrHttpError(422))).toBe(true);
    expect(isTerminalOcrError(new FileTextError('FILE_TEXT_INVALID'))).toBe(true);
    expect(isTerminalOcrError(new FileTextError('FILE_TEXT_TOO_LARGE'))).toBe(true);
    expect(isTerminalOcrError(new FileTextError('FILE_TEXT_UNSUPPORTED'))).toBe(true);
    expect(isTerminalOcrError({ code: 'FILE_TEXT_TOO_LARGE' })).toBe(true);
    expect(isTerminalOcrError({ code: 'FILE_TEXT_UNSUPPORTED' })).toBe(true);
    expect(isTerminalOcrError(new OcrHttpError(500))).toBe(false);
    expect(isTerminalOcrError(new OcrHttpError(503))).toBe(false);
    expect(isTerminalOcrError(new FileTextError('FILE_TEXT_TIMEOUT'))).toBe(false);
    expect(isTerminalOcrError(new Error('ECONNRESET'))).toBe(false);
  });

  it('для битого/опасного DOCX (INVALID/TOO_LARGE/UNSUPPORTED) и терминального processChunk сразу маркирует failed без ретраев, а 5xx/таймаут ретраит', async () => {
    const docxRow = {
      ...fileRow,
      name: 'broken.docx',
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    };
    const triageJob = {
      kind: 'triage' as const,
      fileId: docxRow.id,
      version: 1,
      sourceKind: 'letter' as const,
    };
    for (const code of ['FILE_TEXT_INVALID', 'FILE_TEXT_TOO_LARGE', 'FILE_TEXT_UNSUPPORTED']) {
      pagesRepo.markExtractFailed.mockClear();
      files.findById.mockResolvedValueOnce(docxRow);
      extractAttachmentText.mockRejectedValueOnce(new FileTextError(code));
      await expect(service.processTriage(triageJob)).resolves.toBeUndefined();
      expect(pagesRepo.markExtractFailed).toHaveBeenCalledWith(
        docxRow.id,
        code,
        1,
        expect.anything(),
      );
    }

    files.findById.mockResolvedValueOnce(docxRow);
    extractAttachmentText.mockRejectedValueOnce(new FileTextError('FILE_TEXT_TIMEOUT'));
    await expect(service.processTriage(triageJob)).rejects.toThrow('FILE_TEXT_TIMEOUT');

    const chunkJob = {
      kind: 'chunk' as const,
      fileId: fileRow.id,
      version: 1,
      fileKind: 'pdf' as const,
      pages: [1],
      sourceKind: 'letter' as const,
      contentSha256: 'sha',
    };
    ocr.recognizePdfPages.mockRejectedValueOnce(new OcrHttpError(422));
    pagesRepo.findByFileVersion.mockResolvedValueOnce([
      { page: 1, text: '', source: 'ocr', confidence: null, ocrStatus: 'failed' },
    ]);
    await expect(service.processChunk(chunkJob)).resolves.toBeUndefined();
    expect(pagesRepo.markPagesFailed).toHaveBeenCalledWith(fileRow.id, 1, [1], expect.anything());

    ocr.recognizePdfPages.mockRejectedValueOnce(new OcrHttpError(500));
    await expect(service.processChunk(chunkJob)).rejects.toThrow(
      'OCR server responded with HTTP 500',
    );
  });

  it('перепроверяет приватность ADR-0050 ДО вызова inspectPdfPages после таймаута PDF.js', async () => {
    // В loadEligibleFile ещё разрешён, но во время 90-с таймаута PDF.js письмо стало конфиденциальным.
    accessRegistry.isTextDenied.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    extractAttachmentText.mockRejectedValueOnce(new Error('FILE_TEXT_TIMEOUT'));

    await service.processTriage({
      kind: 'triage',
      fileId: fileRow.id,
      version: 1,
      sourceKind: 'letter',
    });

    expect(ocr.inspectPdfPages).not.toHaveBeenCalled();
    expect(pagesRepo.deleteAllByFileIds).toHaveBeenCalledWith([fileRow.id]);
    expect(pagesRepo.saveExtractSummary).not.toHaveBeenCalled();
    expect(queue.enqueueChunk).not.toHaveBeenCalled();
  });

  it('принимает смещённый %PDF- в первых 1024 байтах (ISO 32000-1) и не ретраит терминальные HTTP 400/413/422', async () => {
    // Преамбула 512 байт + %PDF-1.7 → проходит в inspectPdfPages.
    const prefixed = Buffer.concat([Buffer.alloc(512, 0x20), Buffer.from('%PDF-1.7\n')]);
    driver.get.mockResolvedValueOnce(Readable.from([prefixed]));
    extractAttachmentText.mockRejectedValueOnce(new Error('FILE_TEXT_TIMEOUT'));
    ocr.inspectPdfPages.mockRejectedValueOnce(new OcrHttpError(422));

    // Терминальная 422 не бросается (без 3× 90-с ретраев BullMQ), а сразу фиксирует failed.
    await expect(
      service.processTriage({
        kind: 'triage',
        fileId: fileRow.id,
        version: 1,
        sourceKind: 'letter',
      }),
    ).resolves.toBeUndefined();
    expect(ocr.inspectPdfPages).toHaveBeenCalledTimes(1);
    expect(pagesRepo.markExtractFailed).toHaveBeenCalledWith(
      fileRow.id,
      'OCR server responded with HTTP 422',
      1,
      expect.anything(),
    );
    expect(queue.enqueueChunk).not.toHaveBeenCalled();

    // Транзиентная 503 обязана проброситься наверх для ретрая BullMQ.
    extractAttachmentText.mockRejectedValueOnce(new Error('FILE_TEXT_TIMEOUT'));
    ocr.inspectPdfPages.mockRejectedValueOnce(new OcrHttpError(503));
    await expect(
      service.processTriage({
        kind: 'triage',
        fileId: fileRow.id,
        version: 1,
        sourceKind: 'letter',
      }),
    ).rejects.toThrow('OCR server responded with HTTP 503');
  });
});
