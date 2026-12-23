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
    lockFile: ReturnType<typeof vi.fn>;
    deleteAllByFileIds: ReturnType<typeof vi.fn>;
  };
  let office: { resolveAccess: ReturnType<typeof vi.fn> };
  let fileText: { extract: ReturnType<typeof vi.fn> };
  let txRunner: { run: ReturnType<typeof vi.fn> };
  let fileAccess: { isTextDenied: ReturnType<typeof vi.fn> };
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
      lockFile: vi.fn(async () => ({ version: 2, deletedAt: null, scanStatus: 'clean' })),
      deleteAllByFileIds: vi.fn(async () => 1),
    };
    office = { resolveAccess: vi.fn(async () => ({ file, canEdit: false, textDenied: false })) };
    fileText = { extract: vi.fn(async () => undefined) };
    txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({ __tx: true })) };
    fileAccess = { isTextDenied: vi.fn(async () => false) };
    service = new FileTextQueryService(
      repo as never,
      pagesRepo as never,
      office as never,
      fileText as never,
      txRunner as never,
      fileAccess as never,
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

  it('лениво гидратирует file_text_pages из старого кэша #922 внутри транзакции под lockFile', async () => {
    const legacyExtract = {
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
    };
    repo.findTextExtract.mockResolvedValueOnce(legacyExtract).mockResolvedValueOnce(legacyExtract);
    pagesRepo.countByFileVersion.mockResolvedValueOnce(0).mockResolvedValueOnce(0);

    await service.searchInFile(file.id, 'u1', 'кэш', 5);

    expect(fileText.extract).not.toHaveBeenCalled();
    expect(pagesRepo.lockFile).toHaveBeenCalledWith(file.id, { __tx: true });
    expect(fileAccess.isTextDenied).toHaveBeenCalledWith(file.id, { __tx: true });
    expect(pagesRepo.upsertPages).toHaveBeenCalledWith(
      file.id,
      2,
      [
        {
          page: 1,
          text: 'Старый цифровой кэш #922',
          source: 'native',
          confidence: null,
          ocrStatus: 'ready',
        },
        { page: 2, text: '', source: 'native', confidence: null, ocrStatus: 'skipped' },
      ],
      { __tx: true },
    );
  });

  it('переизвлекает текст при пустом failed-стабе вместо возврата пустой выдачи', async () => {
    repo.findTextExtract
      .mockResolvedValueOnce({
        fileId: file.id,
        version: 2,
        kind: 'pdf',
        totalPages: null,
        ocrStatus: 'failed',
        pages: [],
        scannedPages: [],
      })
      .mockResolvedValueOnce({
        fileId: file.id,
        version: 2,
        kind: 'pdf',
        totalPages: 1,
        ocrStatus: 'none',
        pages: [{ page: 1, text: 'Извлечённый текст' }],
        scannedPages: [],
      });

    const res = await service.searchInFile(file.id, 'u1', 'текст', 5);

    expect(fileText.extract).toHaveBeenCalledWith(file.id, 'u1', undefined);
    expect(res.totalPages).toBe(1);
    expect(res.ocrStatus).toBe('none');
  });

  it('прерывает ленивую гидратацию с 403 и чистит кэш при гонке ADR-0050 (isTextDenied в tx)', async () => {
    const legacyExtract = {
      fileId: file.id,
      version: 2,
      kind: 'pdf',
      totalPages: 1,
      ocrStatus: 'none',
      pages: [{ page: 1, text: 'Секретный текст' }],
      scannedPages: [],
    };
    repo.findTextExtract.mockResolvedValueOnce(legacyExtract);
    pagesRepo.countByFileVersion.mockResolvedValueOnce(0);
    fileAccess.isTextDenied.mockResolvedValueOnce(true);

    await expect(service.searchInFile(file.id, 'u1', 'секрет', 5)).rejects.toMatchObject({
      code: ErrorCode.FILE_TEXT_FORBIDDEN,
      httpStatus: 403,
    });
    expect(pagesRepo.deleteAllByFileIds).toHaveBeenCalledWith([file.id], { __tx: true });
    expect(pagesRepo.upsertPages).not.toHaveBeenCalled();
  });

  it('не пишет устаревшие страницы при смене версии и чистит кэш при удалении/карантине в tx', async () => {
    const legacyExtract = {
      fileId: file.id,
      version: 2,
      kind: 'pdf',
      totalPages: 1,
      ocrStatus: 'none',
      pages: [{ page: 1, text: 'Текст v2' }],
      scannedPages: [],
    };

    // Смена версии (v2 → v3) под lockFile: пропускаем без удаления кэша новой версии v3.
    repo.findTextExtract.mockResolvedValueOnce(legacyExtract);
    pagesRepo.countByFileVersion.mockResolvedValueOnce(0);
    pagesRepo.lockFile.mockResolvedValueOnce({ version: 3, deletedAt: null, scanStatus: 'clean' });
    await service.searchInFile(file.id, 'u1', 'текст', 5);
    expect(pagesRepo.upsertPages).not.toHaveBeenCalled();
    expect(pagesRepo.deleteAllByFileIds).not.toHaveBeenCalled();

    // Пометка заражённым/удалённым под lockFile: чистим кэш и не пишем страницы.
    repo.findTextExtract.mockResolvedValueOnce(legacyExtract);
    pagesRepo.countByFileVersion.mockResolvedValueOnce(0);
    pagesRepo.lockFile.mockResolvedValueOnce({
      version: 2,
      deletedAt: null,
      scanStatus: 'infected',
    });
    await service.searchInFile(file.id, 'u1', 'текст', 5);
    expect(pagesRepo.deleteAllByFileIds).toHaveBeenCalledWith([file.id], { __tx: true });
    expect(pagesRepo.upsertPages).not.toHaveBeenCalled();
  });

  it('searchInFile делает fallback по раскладке клавиатуры при пустой выдаче (#1807)', async () => {
    pagesRepo.searchInFile
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ page: 5, source: 'native', confidence: null, snippet: '…nodus…' }]);

    const res = await service.searchInFile(file.id, 'u1', 'тщвгы', 5);

    expect(pagesRepo.searchInFile).toHaveBeenCalledTimes(2);
    expect(pagesRepo.searchInFile).toHaveBeenNthCalledWith(1, file.id, 2, 'тщвгы', 5);
    expect(pagesRepo.searchInFile).toHaveBeenNthCalledWith(2, file.id, 2, 'nodus', 5);
    expect(res.hits).toHaveLength(1);
    expect(res.hits[0]?.page).toBe(5);
  });
});
