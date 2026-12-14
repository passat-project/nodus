import { Readable } from 'node:stream';

import { describe, expect, it, vi } from 'vitest';

import { FileStorageProvider } from './file-storage.provider.js';

describe('FileStorageProvider.getDerivative (#464)', () => {
  function makeProvider() {
    const driver = {
      get: vi.fn().mockResolvedValue(Readable.from(Buffer.from('%PDF-1.4'))),
      put: vi.fn(),
      remove: vi.fn(),
    };
    const repository = {
      findById: vi.fn().mockResolvedValue({
        id: 'f-1',
        name: 'Договор № 12.docx',
        mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        version: 2,
        key: 'k-1',
        blobId: 'b-1',
        size: 100,
        scanStatus: 'clean',
      }),
    };
    const derivatives = {
      find: vi.fn().mockResolvedValue({
        status: 'ready',
        key: 'k-pdf',
        blobId: 'b-pdf',
        mime: 'application/pdf',
        size: 2048,
      }),
    };
    const contentBlobs = {
      storeStream: vi.fn(),
      finalizeDeletingBlobs: vi.fn(async () => ({ deletedBlobs: 0, failed: false })),
    };
    const trashRepo = {
      collectAndDeleteInTx: vi.fn(),
      invalidateMetaCache: vi.fn(),
    };
    const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) };
    const provider = new FileStorageProvider(
      driver as never,
      repository as never,
      derivatives as never,
      { bucket: 'nodus' } as never,
      contentBlobs as never,
      trashRepo as never,
      txRunner as never,
    );
    return { provider, driver, repository, derivatives, contentBlobs, trashRepo, txRunner };
  }

  it('отдаёт готовую PDF-производную с именем <basename>.pdf', async () => {
    const ctx = makeProvider();
    const res = await ctx.provider.getDerivative('f-1', 'pdf');
    expect(res).not.toBeNull();
    expect(res!.mime).toBe('application/pdf');
    expect(res!.name).toMatch(/\.pdf$/);
    expect(res!.size).toBe(2048);
  });

  it('возвращает null, если файла/производной нет, статус не ready или драйвер упал', async () => {
    const ctx = makeProvider();
    ctx.repository.findById.mockResolvedValueOnce(null);
    expect(await ctx.provider.getDerivative('missing', 'pdf')).toBeNull();

    ctx.derivatives.find.mockResolvedValueOnce({ status: 'pending', key: null });
    expect(await ctx.provider.getDerivative('f-1', 'pdf')).toBeNull();

    ctx.driver.get.mockRejectedValueOnce(new Error('NoSuchKey'));
    expect(await ctx.provider.getDerivative('f-1', 'pdf')).toBeNull();
  });

  it('блокирует отдачу get() и getDerivative() для заражённого файла (scanStatus = infected, фикс F3)', async () => {
    const ctx = makeProvider();
    ctx.repository.findById.mockResolvedValue({
      id: 'f-bad',
      name: 'evil.docx',
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      version: 1,
      key: 'k-bad',
      blobId: 'b-bad',
      size: 100,
      scanStatus: 'infected',
    });
    expect(await ctx.provider.get('f-bad')).toBeNull();
    expect(await ctx.provider.getDerivative('f-bad', 'pdf')).toBeNull();
    expect(ctx.driver.get).not.toHaveBeenCalled();
  });
});
