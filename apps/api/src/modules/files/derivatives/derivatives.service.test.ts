import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Readable } from 'node:stream';

import { DerivativesService } from './derivatives.service.js';
import type { DerivativesConfig } from './derivatives.config.js';
import type { DerivativesRepository } from './derivatives.repository.js';
import type { FileObjectRow } from '../files.repository.js';
import type { MinioStorageDriver } from '../storage/minio-storage.driver.js';
import { ContentBlobService } from '../storage/content-blob.service.js';

const FILE_ID = '00000000-0000-4000-8000-0000000000f1';
const DONOR_FILE_ID = '00000000-0000-4000-8000-0000000000d1';
const SRC_BLOB_ID = '00000000-0000-4000-8000-0000000000b1';
const DONOR_PDF_BLOB_ID = '00000000-0000-4000-8000-0000000000b9';
const SRC_SHA = 'a'.repeat(64);

function makeFile(overrides: Partial<FileObjectRow> = {}): FileObjectRow {
  return {
    id: FILE_ID,
    ownerId: '00000000-0000-4000-8000-000000000001',
    bucket: 'nodus-files',
    key: `files/${FILE_ID}/v1`,
    blobId: SRC_BLOB_ID,
    version: 1,
    name: 'Смета.docx',
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    size: 1024,
    scanStatus: 'pending',
    derivedFrom: null,
    createdAt: new Date(),
    ...overrides,
  };
}

const CONFIG: DerivativesConfig = {
  gotenbergUrl: 'http://gotenberg-test:3000',
  pdfExtensions: ['docx', 'odt', 'rtf'],
};

describe('DerivativesService (#139, #1504)', () => {
  const tx = { marker: 'tx' };
  const files = {
    findById: vi.fn(),
    findBlobSha256: vi.fn(),
    lockForSave: vi.fn(),
  };
  const derivatives = {
    find: vi.fn(),
    ensurePending: vi.fn(),
    markReady: vi.fn(),
    markFailed: vi.fn(async () => undefined),
    findReadyCandidatesBySourceSha256: vi.fn(),
  };
  const driver = { get: vi.fn(), put: vi.fn(), remove: vi.fn(async () => undefined) };
  const blobsRepo = {
    findActiveBySha256: vi.fn(),
    lockActiveByIdInTx: vi.fn(),
    ensureActiveInTx: vi.fn(),
  };
  const txRunner = { run: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)) };
  const fileAccess = { isTextDenied: vi.fn() };
  const logger = { setContext: vi.fn(), info: vi.fn(), warn: vi.fn() };
  let contentBlobs: ContentBlobService;
  let service: DerivativesService;

  beforeEach(() => {
    vi.clearAllMocks();
    files.findBlobSha256.mockResolvedValue(SRC_SHA);
    files.lockForSave.mockImplementation(async () => ({ file: makeFile(), latest: null }));
    derivatives.findReadyCandidatesBySourceSha256.mockResolvedValue([]);
    fileAccess.isTextDenied.mockResolvedValue(false);
    blobsRepo.findActiveBySha256.mockResolvedValue(null);
    blobsRepo.ensureActiveInTx.mockImplementation(async (_t, input) => ({
      blob: {
        id: input.candidate.id,
        bucket: input.bucket,
        sha256: input.sha256,
        storageKey: input.candidate.storageKey,
        size: input.size,
        state: 'active',
      },
      usedCandidate: true,
    }));
    contentBlobs = new ContentBlobService(
      driver as never,
      blobsRepo as never,
      txRunner as never,
      { bucket: 'nodus-files' } as never,
      logger as never,
    );
    service = new DerivativesService(
      files as never,
      derivatives as never as DerivativesRepository,
      driver as never as MinioStorageDriver,
      contentBlobs,
      blobsRepo as never,
      txRunner as never,
      fileAccess as never,
      CONFIG,
      logger as never,
    );
  });

  it('готовая производная — no-op (идемпотентность job)', async () => {
    files.findById.mockResolvedValue(makeFile());
    derivatives.find.mockResolvedValue({ status: 'ready', key: 'files/blobs/aa/bb/pdf' });
    await service.generatePdf(FILE_ID, 1);
    expect(driver.get).not.toHaveBeenCalled();
  });

  it('docx → конвертация через Gotenberg с обезличенным именем, сохранение в CAS-блоб с sourceSha256', async () => {
    files.findById.mockResolvedValue(makeFile());
    derivatives.find.mockResolvedValueOnce(null).mockResolvedValueOnce({ status: 'pending' });
    driver.get.mockResolvedValue(Readable.from([Buffer.from('docx-bytes')]));
    let uploadedFilename: string | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        const fd = init?.body as FormData;
        const entry = fd?.get('files') as File | null;
        uploadedFilename = entry?.name ?? null;
        return new Response(Buffer.from('%PDF-fake'), { status: 200 });
      }),
    );
    driver.put.mockResolvedValue({ etag: 'e', bytes: 9 });

    await service.generatePdf(FILE_ID, 1);

    expect(uploadedFilename).toBe('document.docx');
    expect(fetch).toHaveBeenCalledWith(
      'http://gotenberg-test:3000/forms/libreoffice/convert',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(driver.put).toHaveBeenCalledWith(
      expect.stringMatching(/^files\/blobs\/[0-9a-f]{2}\/[0-9a-f]{2}\/[0-9a-f]{64}-/),
      9,
      'application/octet-stream',
      expect.anything(),
    );
    expect(fileAccess.isTextDenied).toHaveBeenCalledWith(FILE_ID, tx);
    expect(derivatives.markReady).toHaveBeenCalledWith(
      expect.objectContaining({
        fileObjectId: FILE_ID,
        version: 1,
        kind: 'pdf',
        sourceSha256: SRC_SHA,
        size: 9,
      }),
      tx,
    );
    vi.unstubAllGlobals();
  });

  it('открытый дубль того же владельца переиспользует готовый PDF-блоб донора БЕЗ Gotenberg (Р5)', async () => {
    const file = makeFile();
    files.findById.mockResolvedValue(file);
    derivatives.find.mockResolvedValueOnce(null).mockResolvedValueOnce({ status: 'pending' });
    derivatives.findReadyCandidatesBySourceSha256.mockResolvedValue([
      {
        fileObjectId: DONOR_FILE_ID,
        blobId: DONOR_PDF_BLOB_ID,
        key: 'files/blobs/cc/dd/donor-pdf',
        size: 4096,
        mime: 'application/pdf',
      },
    ]);
    blobsRepo.lockActiveByIdInTx.mockResolvedValue({
      id: DONOR_PDF_BLOB_ID,
      bucket: 'nodus-files',
      sha256: 'c'.repeat(64),
      storageKey: 'files/blobs/cc/dd/donor-pdf',
      size: 4096,
      state: 'active',
    });

    await service.generatePdf(FILE_ID, 1);

    expect(derivatives.findReadyCandidatesBySourceSha256).toHaveBeenCalledWith(
      SRC_SHA,
      'pdf',
      FILE_ID,
      file.ownerId,
      5,
    );
    expect(driver.get).not.toHaveBeenCalled();
    expect(driver.put).not.toHaveBeenCalled();
    expect(fileAccess.isTextDenied).toHaveBeenCalledWith(DONOR_FILE_ID, tx);
    expect(derivatives.markReady).toHaveBeenCalledWith(
      {
        fileObjectId: FILE_ID,
        version: 1,
        kind: 'pdf',
        key: 'files/blobs/cc/dd/donor-pdf',
        blobId: DONOR_PDF_BLOB_ID,
        sourceSha256: SRC_SHA,
        size: 4096,
      },
      tx,
    );
  });

  it('конфиденциальный файл (isTextDenied=true) не ищет донора и пишет sourceSha256 = null (ADR-0050)', async () => {
    files.findById.mockResolvedValue(makeFile());
    derivatives.find.mockResolvedValueOnce(null).mockResolvedValueOnce({ status: 'pending' });
    fileAccess.isTextDenied.mockResolvedValue(true);
    driver.get.mockResolvedValue(Readable.from([Buffer.from('secret-docx')]));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(Buffer.from('%PDF-sec'), { status: 200 })),
    );
    driver.put.mockResolvedValue({ etag: 'e', bytes: 8 });

    await service.generatePdf(FILE_ID, 1);

    expect(derivatives.findReadyCandidatesBySourceSha256).not.toHaveBeenCalled();
    expect(derivatives.markReady).toHaveBeenCalledWith(
      expect.objectContaining({ sourceSha256: null, size: 8 }),
      tx,
    );
    vi.unstubAllGlobals();
  });

  it('если файл удалён во время работы Gotenberg, отменяет запись без создания сироты и без markFailed', async () => {
    files.findById.mockResolvedValue(makeFile());
    derivatives.find.mockResolvedValue(null);
    files.lockForSave.mockResolvedValue(null);
    driver.get.mockResolvedValue(Readable.from([Buffer.from('docx')]));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(Buffer.from('%PDF-ab'), { status: 200 })),
    );
    driver.put.mockResolvedValue({ etag: 'e', bytes: 7 });

    await service.generatePdf(FILE_ID, 1);

    expect(blobsRepo.ensureActiveInTx).not.toHaveBeenCalled();
    expect(derivatives.markReady).not.toHaveBeenCalled();
    expect(derivatives.markFailed).not.toHaveBeenCalled();
    // Загруженный кандидат удалён компенсацией!
    expect(driver.remove).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it('если производная уже стала ready в tx (конкурентный Gotenberg), не перезаписывает blobId и удаляет свой кандидат', async () => {
    files.findById.mockResolvedValue(makeFile());
    derivatives.find
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ status: 'ready', blobId: 'existing-blob' });
    driver.get.mockResolvedValue(Readable.from([Buffer.from('docx')]));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(Buffer.from('%PDF-dup'), { status: 200 })),
    );
    driver.put.mockResolvedValue({ etag: 'e', bytes: 8 });

    await service.generatePdf(FILE_ID, 1);

    expect(blobsRepo.ensureActiveInTx).not.toHaveBeenCalled();
    expect(derivatives.markReady).not.toHaveBeenCalled();
    expect(driver.remove).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it('xlsx не конвертируется и infected пропускается', async () => {
    files.findById.mockResolvedValueOnce(makeFile({ name: 'Ведомость.xlsx' }));
    await service.generatePdf(FILE_ID, 1);
    files.findById.mockResolvedValueOnce(makeFile({ scanStatus: 'infected' }));
    await service.generatePdf(FILE_ID, 1);
    expect(driver.get).not.toHaveBeenCalled();
  });

  it('Gotenberg недоступен (500) — бросок без markReady', async () => {
    files.findById.mockResolvedValue(makeFile());
    derivatives.find.mockResolvedValue(null);
    driver.get.mockResolvedValue(Readable.from([Buffer.from('x')]));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('boom', { status: 500 })),
    );
    await expect(service.generatePdf(FILE_ID, 1)).rejects.toThrow(/Gotenberg convert failed/);
    expect(derivatives.markReady).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('GOTENBERG_URL пуст — конвейер выключен, тихий no-op', async () => {
    const off = new DerivativesService(
      files as never,
      derivatives as never,
      driver as never,
      contentBlobs,
      blobsRepo as never,
      txRunner as never,
      fileAccess as never,
      { ...CONFIG, gotenbergUrl: null },
      logger as never,
    );
    await off.generatePdf(FILE_ID, 1);
    expect(files.findById).not.toHaveBeenCalled();
  });
});
