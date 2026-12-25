import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { HttpRapidOcrProvider } from './http-rapid-ocr.provider.js';

describe('HttpRapidOcrProvider: потоковая передача PDF с диска (#1899)', () => {
  it('потоково отправляет PDF через filePath (openAsBlob) в pdf-info, pdf-text и pdf-pages', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nodus-ocr-prov-test-'));
    const pdfPath = join(dir, 'huge.pdf');
    await writeFile(pdfPath, '%PDF-1.7\nhello-stream');
    try {
      const seenUrls: string[] = [];
      const seenBodies: string[] = [];
      const fetchFn = vi.fn<typeof fetch>(async (url, init) => {
        seenUrls.push(String(url));
        const form = init?.body as FormData;
        const file = form.get('file') as File;
        seenBodies.push(await file.text());
        if (String(url).endsWith('/v1/ocr/pdf-info')) {
          return new Response(JSON.stringify({ totalPages: 12 }), { status: 200 });
        }
        if (String(url).endsWith('/v1/ocr/pdf-text')) {
          expect(form.get('max_pages')).toBe('50');
          return new Response(
            JSON.stringify({
              totalPages: 12,
              elapsedMs: 120,
              pages: [
                { page: 1, text: 'Титульный лист' },
                { page: 2, text: '' },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            totalPages: 12,
            elapsedMs: 300,
            pages: [{ page: 2, text: 'Скан-страница', confidence: 0.91, rotation: 0 }],
          }),
          { status: 200 },
        );
      });

      const provider = new HttpRapidOcrProvider(
        { baseUrl: 'http://ocr:9008', timeoutMs: 10_000 },
        fetchFn,
      );

      expect(await provider.inspectPdfPages({ filePath: pdfPath, fileName: 'huge.pdf' })).toBe(12);
      const native = await provider.extractPdfText({
        filePath: pdfPath,
        fileName: 'huge.pdf',
        maxPages: 50,
      });
      expect(native).toEqual({
        totalPages: 12,
        elapsedMs: 120,
        pages: [
          { page: 1, text: 'Титульный лист' },
          { page: 2, text: '' },
        ],
      });
      const ocr = await provider.recognizePdfPages({
        filePath: pdfPath,
        filename: 'huge.pdf',
        pages: [2],
      });
      expect(ocr.pages[0]?.text).toBe('Скан-страница');
      expect(seenUrls).toEqual([
        'http://ocr:9008/v1/ocr/pdf-info',
        'http://ocr:9008/v1/ocr/pdf-text',
        'http://ocr:9008/v1/ocr/pdf-pages',
      ]);
      expect(seenBodies).toEqual([
        '%PDF-1.7\nhello-stream',
        '%PDF-1.7\nhello-stream',
        '%PDF-1.7\nhello-stream',
      ]);

      // Отсутствие и buffer, и filePath — явная ошибка.
      await expect(provider.extractPdfText({ fileName: 'empty.pdf' })).rejects.toThrow(
        /requires either buffer or filePath/,
      );

      // Некорректный JSON-ответ /v1/ocr/pdf-text отклоняется явной ошибкой.
      const badProvider = new HttpRapidOcrProvider(
        { baseUrl: 'http://ocr:9008', timeoutMs: 5_000 },
        vi.fn<typeof fetch>(
          async () => new Response(JSON.stringify({ totalPages: 'bad' }), { status: 200 }),
        ),
      );
      await expect(
        badProvider.extractPdfText({ filePath: pdfPath, fileName: 'huge.pdf' }),
      ).rejects.toThrow('invalid pdf-text payload');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
