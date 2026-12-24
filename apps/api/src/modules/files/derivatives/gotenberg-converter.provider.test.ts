import { afterEach, describe, expect, it, vi } from 'vitest';

import { GotenbergConverterProvider } from './gotenberg-converter.provider.js';

/** Unit-тесты конвертера HTML→PDF через Gotenberg (проверка UTF-8 BOM и MIME-типа). */
describe('GotenbergConverterProvider', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('отправляет index.html с UTF-8 BOM и типом text/html; charset=utf-8, сохраняя кириллицу', async () => {
    let capturedForm: FormData | null = null;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      capturedForm = init?.body as FormData;
      return new Response(new Uint8Array([37, 80, 68, 70]), { status: 200 });
    });
    const logger = { setContext: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const provider = new GotenbergConverterProvider(
      { gotenbergUrl: 'http://gotenberg.local:3000' } as never,
      logger as never,
    );

    const pdf = await provider.htmlToPdf('<html><body><p>Договор № 12</p></body></html>', []);
    expect(pdf.byteLength).toBe(4);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const files = capturedForm!.getAll('files');
    expect(files).toHaveLength(1);
    const indexBlob = files[0] as File;
    expect(indexBlob.type).toBe('text/html; charset=utf-8');
    const rawBytes = new Uint8Array(await indexBlob.arrayBuffer());
    // UTF-8 BOM: EF BB BF
    expect([...rawBytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(Buffer.from(rawBytes.slice(3)).toString('utf8')).toContain('Договор № 12');
  });

  it('не дублирует UTF-8 BOM, если входной HTML уже начинается с \\uFEFF', async () => {
    let capturedForm: FormData | null = null;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      capturedForm = init?.body as FormData;
      return new Response(new Uint8Array([37, 80, 68, 70]), { status: 200 });
    });
    const provider = new GotenbergConverterProvider(
      { gotenbergUrl: 'http://gotenberg.local:3000' } as never,
      { setContext: vi.fn() } as never,
    );

    await provider.htmlToPdf('\uFEFF<html><body>Кириллица</body></html>', []);
    const indexBlob = capturedForm!.getAll('files')[0] as File;
    const rawBytes = new Uint8Array(await indexBlob.arrayBuffer());
    expect([...rawBytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    // Второй BOM не должен добавляться.
    expect([...rawBytes.slice(3, 6)]).not.toEqual([0xef, 0xbb, 0xbf]);
  });
});
