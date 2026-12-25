import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { describe, expect, it, vi } from 'vitest';

import { OcrHttpError } from '../../../core/ocr/http-rapid-ocr.provider.js';
import { FileTextError } from '../text/file-text.config.js';
import {
  cleanupOrphanedOcrTempFiles,
  OCR_API_TEMP_PREFIX,
  runChunkRecognitionFromStream,
  runLargePdfTriageFlow,
  spoolStreamToTempFile,
  triageLargePdfFromDisk,
} from './file-ocr-stream.helpers.js';

const mockLogger = { setContext: vi.fn(), info: vi.fn(), warn: vi.fn() };

describe('потоковый OCR крупных PDF до 500 МБ (#1899)', () => {
  it('spoolStreamToTempFile потоково пишет файл, считает SHA-256 и удаляет temp при превышении лимита', async () => {
    const payload = Buffer.from('%PDF-1.7\nlarge-content-block');
    const spooled = await spoolStreamToTempFile(Readable.from([payload]), 1024, '.pdf');
    expect(existsSync(spooled.filePath)).toBe(true);
    expect(spooled.size).toBe(payload.length);
    expect(spooled.sha256).toBe(createHash('sha256').update(payload).digest('hex'));
    await spooled.cleanup();
    expect(existsSync(spooled.filePath)).toBe(false);
    // Повторный cleanup идемпотентен.
    await spooled.cleanup();

    await expect(
      spoolStreamToTempFile(Readable.from([Buffer.alloc(30), Buffer.alloc(30)]), 50, '.pdf'),
    ).rejects.toBeInstanceOf(FileTextError);
  });

  it('triageLargePdfFromDisk проверяет %PDF-, использует extractPdfText и откатывается на inspectPdfPages', async () => {
    const file = { id: 'f-1', version: 1, name: 'drawings.pdf' };

    // 1. Не-PDF → терминальная ошибка без обращения к OCR-серверу.
    const bad = await spoolStreamToTempFile(Readable.from([Buffer.from('not-a-pdf')]), 1024);
    try {
      const res = await triageLargePdfFromDisk({
        file,
        filePath: bad.filePath,
        maxPages: 100,
        ocr: { isAvailable: () => true },
        abortIfDenied: async () => false,
        logger: mockLogger,
      });
      expect(res.terminalError).toBe('FILE_TEXT_INVALID');
    } finally {
      await bad.cleanup();
    }

    // 2. Успешный extractPdfText разделяет текстовые страницы и сканы.
    const good = await spoolStreamToTempFile(Readable.from([Buffer.from('%PDF-1.7\nbody')]), 1024);
    try {
      const extractPdfText = vi.fn(async () => ({
        totalPages: 2,
        elapsedMs: 50,
        pages: [
          {
            page: 1,
            text: 'Пояснительная записка к проекту строительства жилого комплекса по адресу г. Минск',
          },
          { page: 2, text: '' },
        ],
      }));
      const res = await triageLargePdfFromDisk({
        file,
        filePath: good.filePath,
        maxPages: 100,
        ocr: { isAvailable: () => true, extractPdfText },
        abortIfDenied: async () => false,
        logger: mockLogger,
      });
      expect(res.totalPages).toBe(2);
      expect(res.ocrNeeded).toEqual([2]);
      expect(res.initialPages[0]).toMatchObject({ page: 1, source: 'native', ocrStatus: 'ready' });
      expect(res.initialPages[1]).toMatchObject({ page: 2, source: 'ocr', ocrStatus: 'pending' });

      // 2b. PDF с 0 страниц из extractPdfText → терминальная ошибка.
      const zeroPages = await triageLargePdfFromDisk({
        file,
        filePath: good.filePath,
        maxPages: 10,
        ocr: {
          isAvailable: () => true,
          extractPdfText: vi.fn(async () => ({ totalPages: 0, elapsedMs: 5, pages: [] })),
        },
        abortIfDenied: async () => false,
        logger: mockLogger,
      });
      expect(zeroPages.terminalError).toBe('PDF contains 0 pages');

      // 3. Транзиентный сбой extractPdfText (503) → fallback на inspectPdfPages с ограничением maxPages.
      const fallbackRes = await triageLargePdfFromDisk({
        file,
        filePath: good.filePath,
        maxPages: 3,
        ocr: {
          isAvailable: () => true,
          extractPdfText: vi.fn(async () => {
            throw new OcrHttpError(503);
          }),
          inspectPdfPages: vi.fn(async () => 10),
        },
        abortIfDenied: async () => false,
        logger: mockLogger,
      });
      expect(fallbackRes.totalPages).toBe(10);
      expect(fallbackRes.ocrNeeded).toEqual([1, 2, 3]);

      // 4. Приватный файл (abortIfDenied=true) прерывает triage до вызова OCR (ADR-0050).
      const denied = await triageLargePdfFromDisk({
        file,
        filePath: good.filePath,
        maxPages: 10,
        ocr: { isAvailable: () => true, extractPdfText },
        abortIfDenied: async () => true,
        logger: mockLogger,
      });
      expect(denied.aborted).toBe(true);
    } finally {
      await good.cleanup();
    }
  });

  it('runLargePdfTriageFlow и runChunkRecognitionFromStream всегда удаляют temp-файл и передают filePath', async () => {
    const file = {
      id: 'f-big',
      version: 1,
      name: 'big.pdf',
      mime: 'application/pdf',
      size: 80 * 1024 * 1024,
      key: 'blobs/big.pdf',
    } as never;

    const markFailed = vi.fn(async () => undefined);
    const persistAndEnqueue = vi.fn(async () => undefined);
    let capturedPath = '';

    await runLargePdfTriageFlow({
      file,
      stream: Readable.from([Buffer.from('%PDF-1.7\ncontent')]),
      maxFileBytes: 500 * 1024 * 1024,
      maxPages: 50,
      ocr: {
        isAvailable: () => true,
        extractPdfText: vi.fn(async (input) => {
          capturedPath = input.filePath ?? '';
          expect(existsSync(capturedPath)).toBe(true);
          return { totalPages: 1, elapsedMs: 10, pages: [{ page: 1, text: '' }] };
        }),
      },
      tryReuseDuplicate: async () => false,
      abortIfDenied: async () => false,
      markFailed,
      persistAndEnqueue,
      logger: mockLogger,
    });

    expect(capturedPath).not.toBe('');
    expect(existsSync(capturedPath)).toBe(false);
    expect(persistAndEnqueue).toHaveBeenCalledOnce();
    expect(markFailed).not.toHaveBeenCalled();

    // Превышение лимита вызывает markFailed без проброса ошибки.
    await runLargePdfTriageFlow({
      file,
      stream: Readable.from([Buffer.alloc(200)]),
      maxFileBytes: 100,
      maxPages: 50,
      ocr: { isAvailable: () => true },
      tryReuseDuplicate: async () => false,
      abortIfDenied: async () => false,
      markFailed,
      persistAndEnqueue,
      logger: mockLogger,
    });
    expect(markFailed).toHaveBeenCalledWith('FILE_TEXT_TOO_LARGE');

    // runChunkRecognitionFromStream для крупного PDF передаёт filePath (не buffer) и чистит temp-файл.
    let chunkPath = '';
    const recognizePdfPages = vi.fn(async (input: { filePath?: string; buffer?: Buffer }) => {
      chunkPath = input.filePath ?? '';
      expect(input.buffer).toBeUndefined();
      expect(existsSync(chunkPath)).toBe(true);
      return {
        totalPages: 1,
        elapsedMs: 50,
        pages: [{ page: 1, text: 'ok', confidence: 0.9, rotation: 0 }],
      };
    });
    const chunkRes = await runChunkRecognitionFromStream({
      stream: Readable.from([Buffer.from('%PDF-1.7\nchunk')]),
      file,
      fileKind: 'pdf',
      pages: [1],
      sourceKind: 'document',
      maxFileBytes: 500 * 1024 * 1024,
      maxInMemoryFileBytes: 120 * 1024 * 1024,
      streamThresholdBytes: 50 * 1024 * 1024,
      ocr: { isAvailable: () => true, recognizePdfPages } as never,
      logger: mockLogger,
    });
    expect('result' in chunkRes).toBe(true);
    expect(chunkPath).not.toBe('');
    expect(existsSync(chunkPath)).toBe(false);
  });

  it('cleanupOrphanedOcrTempFiles удаляет только файлы с префиксом nodus-api-ocr- (#1899)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nodus-orphan-test-'));
    try {
      const orphan = join(dir, `${OCR_API_TEMP_PREFIX}deadbeef.pdf`);
      const foreign = join(dir, 'other-file.pdf');
      await writeFile(orphan, '%PDF-1.7');
      await writeFile(foreign, '%PDF-1.7');
      const removed = await cleanupOrphanedOcrTempFiles(0, dir);
      expect(removed).toBe(1);
      expect(existsSync(orphan)).toBe(false);
      expect(existsSync(foreign)).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
