import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';

import { FileTextError } from '../text/file-text.config.js';
import {
  buildExtractSummaryFromPages,
  classifyPdfPages,
  cloneDuplicatePages,
  readStreamWithSha256,
  splitOcrChunks,
} from './file-ocr.helpers.js';
import { isTerminalOcrError } from './file-ocr-pdf-triage.js';

describe('file-ocr.helpers', () => {
  it('splitOcrChunks выделяет Fast-Track стр. 1-2 и режет хвост пачками по chunkSize', () => {
    expect(splitOcrChunks([1, 2, 3, 4, 5, 6, 7, 8, 9], 2, 3)).toEqual({
      fastTrack: [1, 2],
      tailChunks: [[3, 4, 5], [6, 7, 8], [9]],
    });
    expect(splitOcrChunks([], 2, 6)).toEqual({ fastTrack: [], tailChunks: [] });
  });

  it('buildExtractSummaryFromPages корректно рассчитывает статусы none/partial/ready/failed', () => {
    const partial = buildExtractSummaryFromPages({
      fileId: 'f1',
      version: 1,
      kind: 'pdf',
      totalPages: 3,
      pages: [
        { page: 1, text: 'Готовая страница', source: 'ocr', confidence: 0.95, ocrStatus: 'ready' },
        { page: 2, text: '', source: 'ocr', confidence: null, ocrStatus: 'pending' },
      ],
    });
    expect(partial.ocrStatus).toBe('partial');
    expect(partial.scannedPages).toEqual([2]);

    const partialFailed = buildExtractSummaryFromPages({
      fileId: 'f1',
      version: 1,
      kind: 'pdf',
      totalPages: 2,
      pages: [
        { page: 1, text: 'Страница 1', source: 'ocr', confidence: 0.95, ocrStatus: 'ready' },
        { page: 2, text: '', source: 'ocr', confidence: null, ocrStatus: 'failed' },
      ],
    });
    // С #1264 документ с частью упавших страниц остаётся в `partial`, чтобы бэкфилл добил failed-страницы.
    expect(partialFailed.ocrStatus).toBe('partial');
    expect(partialFailed.scannedPages).toEqual([2]);

    const allReady = buildExtractSummaryFromPages({
      fileId: 'f1',
      version: 1,
      kind: 'pdf',
      totalPages: 2,
      pages: [
        { page: 1, text: 'Страница 1', source: 'ocr', confidence: 0.95, ocrStatus: 'ready' },
        { page: 2, text: 'Страница 2', source: 'ocr', confidence: 0.92, ocrStatus: 'ready' },
      ],
    });
    expect(allReady.ocrStatus).toBe('ready');
    expect(allReady.scannedPages).toEqual([]);
  });

  it('cloneDuplicatePages и classifyPdfPages корректно готовят страницы к записи', () => {
    const cloned = cloneDuplicatePages([
      { page: 1, text: 'Текст', source: 'ocr', confidence: 0.95, ocrStatus: 'ready' },
      { page: 2, text: '', source: 'native', confidence: null, ocrStatus: 'failed' },
    ]);
    expect(cloned).toEqual([
      { page: 1, text: 'Текст', source: 'ocr', confidence: 0.95, ocrStatus: 'ready' },
      { page: 2, text: '', source: 'native', confidence: null, ocrStatus: 'skipped' },
    ]);

    const { initialPages, ocrNeeded } = classifyPdfPages([
      {
        page: 1,
        text: 'Официальное письмо по договору подряда № 16-02/4941 от 08.06.2026.',
      },
      { page: 2, text: '' },
    ]);
    expect(ocrNeeded).toEqual([2]);
    expect(initialPages[0]?.ocrStatus).toBe('ready');
    expect(initialPages[1]?.ocrStatus).toBe('pending');
  });

  it('readStreamWithSha256 бросает терминальную FileTextError(FILE_TEXT_TOO_LARGE) при превышении maxBytes', async () => {
    const okStream = Readable.from([Buffer.from('abc'), Buffer.from('def')]);
    const ok = await readStreamWithSha256(okStream, 6);
    expect(ok.buffer.toString('utf8')).toBe('abcdef');
    expect(ok.sha256).toHaveLength(64);

    const oversizedStream = Readable.from([Buffer.alloc(5, 0x41), Buffer.alloc(5, 0x42)]);
    let caught: unknown;
    try {
      await readStreamWithSha256(oversizedStream, 8);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(FileTextError);
    expect((caught as FileTextError).code).toBe('FILE_TEXT_TOO_LARGE');
    expect(isTerminalOcrError(caught)).toBe(true);
    expect(oversizedStream.destroyed).toBe(true);
  });
});
