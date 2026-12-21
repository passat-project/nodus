import { describe, expect, it, vi } from 'vitest';

import type { OcrProvider } from '../ports/ocr-provider.port.js';
import {
  HttpRapidOcrProvider,
  MAX_OCR_RESPONSE_BYTES,
  OcrHttpError,
  PDF_INFO_MAX_TIMEOUT_MS,
} from './http-rapid-ocr.provider.js';
import { NoopOcrProvider } from './noop-ocr.provider.js';

describe('NoopOcrProvider', () => {
  it('возвращает isAvailable=false и отклоняет запросы OCR', async () => {
    const provider: OcrProvider = new NoopOcrProvider();
    expect(provider.isAvailable()).toBe(false);
    await expect(
      provider.recognizeImage({ buffer: Buffer.from('x'), filename: 'a.png', mime: 'image/png' }),
    ).rejects.toThrow('OCR provider is disabled');
    await expect(
      provider.recognizePdfPages({ buffer: Buffer.from('%PDF-'), filename: 'a.pdf', pages: [1] }),
    ).rejects.toThrow('OCR provider is disabled');
  });
});

describe('HttpRapidOcrProvider', () => {
  it('отклоняет не-HTTP(S) схемы baseUrl в конструкторе (W1-21)', () => {
    expect(
      () => new HttpRapidOcrProvider({ baseUrl: 'file:///etc/passwd', timeoutMs: 5_000 }),
    ).toThrow(/http: or https:/);
  });

  it('отправляет растровое изображение с Bearer-токеном и разбирает результат', async () => {
    const fetchFn = vi.fn<typeof fetch>(async (url, init) => {
      expect(url).toBe('http://ocr:9008/v1/ocr/image');
      expect(init?.method).toBe('POST');
      expect(init?.redirect).toBe('error');
      expect((init?.headers as Record<string, string>)?.Authorization).toBe(
        'Bearer secret-token-1234',
      );
      expect(init?.body).toBeInstanceOf(FormData);
      return new Response(
        JSON.stringify({
          totalPages: 1,
          pages: [
            { page: 1, text: 'Договор поставки № 16-02/4941', confidence: 0.96, rotation: 90 },
          ],
          elapsedMs: 420,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const provider = new HttpRapidOcrProvider(
      { baseUrl: 'http://ocr:9008/', authToken: 'secret-token-1234', timeoutMs: 10_000 },
      fetchFn,
    );
    expect(provider.isAvailable()).toBe(true);
    const result = await provider.recognizeImage({
      buffer: Buffer.from([0xff, 0xd8, 0xff]),
      filename: 'scan.jpg',
      mime: 'image/jpeg',
    });

    expect(result).toEqual({
      totalPages: 1,
      pages: [
        {
          page: 1,
          text: 'Договор поставки № 16-02/4941',
          confidence: 0.96,
          rotation: 90,
          error: null,
        },
      ],
      elapsedMs: 420,
    });
  });

  it('отправляет выбранные страницы PDF и возвращает пустой результат без вызова при pages=[]', async () => {
    const fetchFn = vi.fn<typeof fetch>(async (url, init) => {
      expect(url).toBe('http://ocr:9008/v1/ocr/pdf-pages');
      const form = init?.body as FormData;
      expect(form.get('pages')).toBe('1,2');
      expect(form.get('dpi')).toBe('250');
      return new Response(
        JSON.stringify({
          totalPages: 10,
          pages: [
            { page: 1, text: 'Шапка письма', confidence: 0.94, rotation: 0 },
            { page: 2, text: '', confidence: 0, rotation: 0, error: 'Render failed' },
          ],
          elapsedMs: 1500,
        }),
        { status: 200 },
      );
    });

    const provider = new HttpRapidOcrProvider(
      { baseUrl: 'http://ocr:9008', timeoutMs: 10_000 },
      fetchFn,
    );

    expect(
      await provider.recognizePdfPages({
        buffer: Buffer.from('%PDF-'),
        filename: 'a.pdf',
        pages: [],
      }),
    ).toEqual({ totalPages: 0, pages: [], elapsedMs: 0 });
    expect(fetchFn).not.toHaveBeenCalled();

    const res = await provider.recognizePdfPages({
      buffer: Buffer.from('%PDF-1.7'),
      filename: 'letter.pdf',
      pages: [1, 2],
      dpi: 250,
    });
    expect(res.totalPages).toBe(10);
    expect(res.pages).toHaveLength(2);
    expect(res.pages[1]?.error).toBe('Render failed');
  });

  it('бросает ошибку со статусом без утечки тела при HTTP 500', async () => {
    const fetchFn = vi.fn<typeof fetch>(
      async () => new Response('sensitive internal stacktrace', { status: 500 }),
    );
    const provider = new HttpRapidOcrProvider(
      { baseUrl: 'http://ocr:9008', timeoutMs: 5_000 },
      fetchFn,
    );

    await expect(
      provider.recognizeImage({ buffer: Buffer.from('x'), filename: 'a.png', mime: 'image/png' }),
    ).rejects.toThrow('OCR server responded with HTTP 500');
  });

  it('отклоняет невалидный JSON и превышение MAX_OCR_RESPONSE_BYTES', async () => {
    const badJsonFetch = vi.fn<typeof fetch>(async () => new Response('not-json', { status: 200 }));
    const provider1 = new HttpRapidOcrProvider(
      { baseUrl: 'http://ocr:9008', timeoutMs: 5_000 },
      badJsonFetch,
    );
    await expect(
      provider1.recognizeImage({ buffer: Buffer.from('x'), filename: 'a.png', mime: 'image/png' }),
    ).rejects.toThrow('invalid JSON');

    const hugeFetch = vi.fn<typeof fetch>(
      async () =>
        new Response('ok', {
          status: 200,
          headers: { 'content-length': String(MAX_OCR_RESPONSE_BYTES + 1) },
        }),
    );
    const provider2 = new HttpRapidOcrProvider(
      { baseUrl: 'http://ocr:9008', timeoutMs: 5_000 },
      hugeFetch,
    );
    await expect(
      provider2.recognizeImage({ buffer: Buffer.from('x'), filename: 'a.png', mime: 'image/png' }),
    ).rejects.toThrow('exceeds');
  });

  it('передаёт prefilter=true в FormData и разбирает флаг skipped ответа (#1250)', async () => {
    let capturedForm: FormData | undefined;
    const fetchFn = vi.fn<typeof fetch>(async (_url, init) => {
      capturedForm = init?.body as FormData;
      return new Response(
        JSON.stringify({
          totalPages: 1,
          elapsedMs: 95,
          skipped: true,
          pages: [{ page: 1, text: '', confidence: 0, rotation: 0, skipped: true }],
        }),
        { status: 200 },
      );
    });
    const provider = new HttpRapidOcrProvider(
      { baseUrl: 'http://ocr:9008', timeoutMs: 5_000 },
      fetchFn,
    );

    const res = await provider.recognizeImage({
      buffer: Buffer.from('img'),
      filename: 'photo.jpg',
      mime: 'image/jpeg',
      prefilter: true,
    });
    expect(capturedForm?.get('prefilter')).toBe('true');
    expect(res.skipped).toBe(true);
    expect(res.pages[0]?.skipped).toBe(true);
  });

  it('inspectPdfPages запрашивает /v1/ocr/pdf-info и валидирует totalPages', async () => {
    const fetchFn = vi.fn<typeof fetch>(async (url, init) => {
      expect(url).toBe('http://ocr:9008/v1/ocr/pdf-info');
      expect(init?.method).toBe('POST');
      expect((init?.headers as Record<string, string>)?.Authorization).toBe('Bearer tok');
      const form = init?.body as FormData;
      const uploaded = form.get('file') as File;
      expect(uploaded.name).toBe('heavy-scan.pdf');
      return new Response(JSON.stringify({ totalPages: 48 }), { status: 200 });
    });
    const provider = new HttpRapidOcrProvider(
      { baseUrl: 'http://ocr:9008/', authToken: 'tok', timeoutMs: 5_000 },
      fetchFn,
    );

    const totalPages = await provider.inspectPdfPages({
      buffer: Buffer.from('%PDF-1.7'),
      fileName: 'heavy-scan.pdf',
    });
    expect(totalPages).toBe(48);

    const badProvider = new HttpRapidOcrProvider(
      { baseUrl: 'http://ocr:9008', timeoutMs: 5_000 },
      vi.fn<typeof fetch>(async () => new Response(JSON.stringify({}), { status: 200 })),
    );
    await expect(
      badProvider.inspectPdfPages({ buffer: Buffer.from('%PDF-1.7'), fileName: 'broken.pdf' }),
    ).rejects.toThrow('invalid pdf-info payload');

    // inspectPdfPages ограничивает таймаут сверху PDF_INFO_MAX_TIMEOUT_MS (30 с) и бросает OcrHttpError со статусом.
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
    try {
      const slowCfgProvider = new HttpRapidOcrProvider(
        { baseUrl: 'http://ocr:9008', timeoutMs: 180_000 },
        vi.fn<typeof fetch>(async () => new Response('corrupt', { status: 422 })),
      );
      await expect(
        slowCfgProvider.inspectPdfPages({ buffer: Buffer.from('%PDF-1.7'), fileName: 'bad.pdf' }),
      ).rejects.toBeInstanceOf(OcrHttpError);
      expect(timeoutSpy).toHaveBeenCalledWith(PDF_INFO_MAX_TIMEOUT_MS);
    } finally {
      timeoutSpy.mockRestore();
    }
  });
});
