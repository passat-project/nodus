import { describe, expect, it, vi } from 'vitest';

import { FileObjectReaderProvider } from './file-object-reader.provider.js';

describe('FileObjectReaderProvider (#464)', () => {
  function makeProvider(gotenbergUrl: string | null = 'http://gotenberg:3000') {
    const files = {
      findByIds: vi
        .fn()
        .mockResolvedValue([
          { id: 'f-1', name: 'doc.docx', mime: 'application/vnd.openxmlformats', size: 100 },
        ]),
      findById: vi.fn(),
    };
    const derivatives = { find: vi.fn() };
    const derivativesService = {
      shouldGeneratePdf: vi.fn((name: string) => name.endsWith('.docx')),
    };
    const derivativesQueue = { enqueuePdf: vi.fn().mockResolvedValue(undefined) };
    const provider = new FileObjectReaderProvider(
      files as never,
      derivatives as never,
      derivativesService as never,
      derivativesQueue as never,
      { gotenbergUrl } as never,
    );
    return { provider, files, derivatives, derivativesService, derivativesQueue };
  }

  it('refs возвращает метаданные файлов и пустой массив на пустой вход', async () => {
    const ctx = makeProvider();
    expect(await ctx.provider.refs([])).toEqual([]);
    expect(await ctx.provider.refs(['f-1'])).toEqual([
      { id: 'f-1', name: 'doc.docx', mime: 'application/vnd.openxmlformats', size: 100 },
    ]);
  });

  it('pdfStatus различает none, ready, failed, pending и выключенный Gotenberg', async () => {
    const ctx = makeProvider();
    ctx.files.findById.mockResolvedValueOnce({ id: 'f-pdf', name: 'a.pdf', version: 1 });
    expect(await ctx.provider.pdfStatus('f-pdf')).toBe('none');

    ctx.files.findById.mockResolvedValue({ id: 'f-doc', name: 'a.docx', version: 2 });
    ctx.derivatives.find.mockResolvedValueOnce({ status: 'ready' });
    expect(await ctx.provider.pdfStatus('f-doc')).toBe('ready');

    ctx.derivatives.find.mockResolvedValueOnce({ status: 'failed' });
    expect(await ctx.provider.pdfStatus('f-doc')).toBe('failed');

    ctx.derivatives.find.mockResolvedValueOnce({ status: 'pending' });
    expect(await ctx.provider.pdfStatus('f-doc')).toBe('pending');

    ctx.derivatives.find.mockResolvedValueOnce(null);
    expect(await ctx.provider.pdfStatus('f-doc')).toBe('pending');

    const noGotenberg = makeProvider(null);
    noGotenberg.files.findById.mockResolvedValueOnce({ id: 'f-doc', name: 'a.docx', version: 1 });
    noGotenberg.derivatives.find.mockResolvedValueOnce(null);
    expect(await noGotenberg.provider.pdfStatus('f-doc')).toBe('none');
  });

  it('ensurePdfQueued ставит генерацию в очередь только для офисного файла при включённом Gotenberg', async () => {
    const ctx = makeProvider();
    ctx.files.findById.mockResolvedValueOnce({ id: 'f-doc', name: 'a.docx', version: 3 });
    await ctx.provider.ensurePdfQueued('f-doc');
    expect(ctx.derivativesQueue.enqueuePdf).toHaveBeenCalledWith('f-doc', 3);

    const noGotenberg = makeProvider(null);
    await noGotenberg.provider.ensurePdfQueued('f-doc');
    expect(noGotenberg.derivativesQueue.enqueuePdf).not.toHaveBeenCalled();
  });
});
