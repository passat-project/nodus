import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { FileTextQueryService } from './file-text-query.service.js';

describe('FileTextQueryService', () => {
  const file = {
    id: '11111111-1111-4111-8111-111111111111',
    ownerId: 'u1',
    bucket: 'nodus',
    key: 'files/doc.pdf',
    version: 2,
    name: 'doc.pdf',
    mime: 'application/pdf',
    size: 5000,
    scanStatus: 'clean',
    derivedFrom: null,
    deletedAt: null,
    createdAt: new Date(),
  };

  let repo: { findTextExtract: ReturnType<typeof vi.fn> };
  let pagesRepo: {
    searchInFile: ReturnType<typeof vi.fn>;
    findPageRange: ReturnType<typeof vi.fn>;
    countByFileVersion: ReturnType<typeof vi.fn>;
    upsertPages: ReturnType<typeof vi.fn>;
  };
  let office: { resolveAccess: ReturnType<typeof vi.fn> };
  let fileText: { extract: ReturnType<typeof vi.fn> };
  let service: FileTextQueryService;

  beforeEach(() => {
    repo = {
      findTextExtract: vi.fn(async () => ({
        fileId: file.id,
        version: 2,
        kind: 'pdf',
        totalPages: 45,
        ocrStatus: 'ready',
      })),
    };
    pagesRepo = {
      searchInFile: vi.fn(async () => [
        { page: 73, source: 'ocr', confidence: 0.94, snippet: '…шифр «72-18П-ПТ»…' },
      ]),
      findPageRange: vi.fn(async () => [
        { page: 1, text: 'Шапка письма', source: 'ocr', confidence: 0.95, ocrStatus: 'ready' },
        { page: 2, text: '', source: 'ocr', confidence: null, ocrStatus: 'pending' },
      ]),
      countByFileVersion: vi.fn(async () => 2),
      upsertPages: vi.fn(async () => undefined),
    };
    office = { resolveAccess: vi.fn(async () => ({ file, canEdit: false, textDenied: false })) };
    fileText = { extract: vi.fn(async () => undefined) };
    service = new FileTextQueryService(
      repo as never,
      pagesRepo as never,
      office as never,
      fileText as never,
    );
  });

  it('отклоняет конфиденциальное письмо с 403 FILE_TEXT_FORBIDDEN и заражённый файл с 410', async () => {
    office.resolveAccess.mockResolvedValueOnce({ file, canEdit: false, textDenied: true });
    await expect(service.searchInFile(file.id, 'u1', 'шифр', 5)).rejects.toMatchObject({
      code: ErrorCode.FILE_TEXT_FORBIDDEN,
    });

    office.resolveAccess.mockResolvedValueOnce({
      file: { ...file, scanStatus: 'infected' },
      canEdit: false,
      textDenied: false,
    });
    await expect(service.readPages(file.id, 'u1', 1, 2)).rejects.toMatchObject({
      code: ErrorCode.FILE_QUARANTINED,
    });
  });

  it('searchInFile возвращает совпадения с номерами страниц и сниппетами', async () => {
    const res = await service.searchInFile(file.id, 'u1', '72-18П-ПТ', 5);
    expect(res).toEqual({
      fileId: file.id,
      name: 'doc.pdf',
      query: '72-18П-ПТ',
      totalPages: 45,
      ocrStatus: 'ready',
      hits: [{ page: 73, source: 'ocr', confidence: 0.94, snippet: '…шифр «72-18П-ПТ»…' }],
    });
  });

  it('readPages возвращает запрошенный диапазон и помечает ещё не готовые страницы в scannedPages', async () => {
    const res = await service.readPages(file.id, 'u1', 1, 2);
    expect(res.pagesRead).toBe(1);
    expect(res.pages).toEqual([{ page: 1, text: 'Шапка письма', source: 'ocr', confidence: 0.95 }]);
    expect(res.scannedPages).toEqual([2]);
    expect(res.ocrStatus).toBe('ready');
  });

  it('лениво гидратирует file_text_pages из старого кэша #922 без повторного парсинга PDF', async () => {
    repo.findTextExtract.mockResolvedValueOnce({
      fileId: file.id,
      version: 2,
      kind: 'pdf',
      totalPages: 2,
      ocrStatus: 'none',
      pages: [
        { page: 1, text: 'Старый цифровой кэш #922' },
        { page: 2, text: '' },
      ],
      scannedPages: [2],
    });
    pagesRepo.countByFileVersion.mockResolvedValueOnce(0);

    await service.searchInFile(file.id, 'u1', 'кэш', 5);

    expect(fileText.extract).not.toHaveBeenCalled();
    expect(pagesRepo.upsertPages).toHaveBeenCalledWith(file.id, 2, [
      {
        page: 1,
        text: 'Старый цифровой кэш #922',
        source: 'native',
        confidence: null,
        ocrStatus: 'ready',
      },
      { page: 2, text: '', source: 'native', confidence: null, ocrStatus: 'skipped' },
    ]);
  });
});
