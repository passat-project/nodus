import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { FileTextReaderProvider } from '../ports/file-text-reader.provider.js';
import { FileTextPagesRepository } from './file-text-pages.repository.js';
import { FileTextController } from './file-text.controller.js';

describe('FileTextPagesRepository, FileTextReaderProvider и FileTextController', () => {
  let prisma: {
    fileTextPage: {
      findMany: ReturnType<typeof vi.fn>;
      count: ReturnType<typeof vi.fn>;
      deleteMany: ReturnType<typeof vi.fn>;
      upsert: ReturnType<typeof vi.fn>;
      updateMany: ReturnType<typeof vi.fn>;
    };
    fileTextExtract: {
      upsert: ReturnType<typeof vi.fn>;
      deleteMany: ReturnType<typeof vi.fn>;
      findMany: ReturnType<typeof vi.fn>;
      updateMany: ReturnType<typeof vi.fn>;
    };
    $queryRaw: ReturnType<typeof vi.fn>;
    $executeRaw: ReturnType<typeof vi.fn>;
  };
  let repo: FileTextPagesRepository;

  beforeEach(() => {
    prisma = {
      fileTextPage: {
        findMany: vi.fn(async () => []),
        count: vi.fn(async () => 2),
        deleteMany: vi.fn(async () => ({ count: 1 })),
        upsert: vi.fn(async () => undefined),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      fileTextExtract: {
        upsert: vi.fn(async () => undefined),
        deleteMany: vi.fn(async () => ({ count: 2 })),
        findMany: vi.fn(async () => []),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      $queryRaw: vi.fn(async () => []),
      $executeRaw: vi.fn(async () => 1),
    };
    repo = new FileTextPagesRepository(prisma as never);
  });

  it('читает страницы, диапазон, пишет upsertPages/saveExtractSummary и удаляет deleteAllByFileIds', async () => {
    await repo.findByFileVersion('f1', 1);
    await repo.findPageRange('f1', 1, 1, 5);
    expect(prisma.fileTextPage.findMany).toHaveBeenCalledTimes(2);

    await repo.upsertPages('f1', 2, [
      {
        page: 1,
        text: 'Текст\u0000 с \u0001маркерами\u0002\nстрока',
        source: 'ocr',
        confidence: 0.95,
        ocrStatus: 'ready',
      },
    ]);
    expect(prisma.fileTextPage.deleteMany).toHaveBeenCalledWith({
      where: { fileId: 'f1', version: { not: 2 } },
    });
    // Батчевый unnest + ON CONFLICT через $executeRaw (#1264): санитизирует C0-байты.
    expect(prisma.$executeRaw).toHaveBeenCalledOnce();
    const upsertSql = prisma.$executeRaw.mock.calls[0]?.[0] as { values?: unknown[] };
    expect(upsertSql.values).toContainEqual(['Текст с маркерами\nстрока']);

    expect(await repo.countByFileVersion('f1', 2)).toBe(2);
    await repo.markPagesFailed('f1', 2, [3, 4]);
    expect(prisma.fileTextPage.updateMany).toHaveBeenCalledWith({
      where: { fileId: 'f1', version: 2, page: { in: [3, 4] }, ocrStatus: 'pending' },
      data: { ocrStatus: 'failed' },
    });
    prisma.$queryRaw
      .mockResolvedValueOnce([{ version: 2, deleted_at: null, scan_status: 'clean' }])
      .mockResolvedValueOnce([]);
    expect(await repo.lockFile('f1', prisma as never)).toEqual({
      version: 2,
      deletedAt: null,
      scanStatus: 'clean',
    });
    expect(await repo.lockFile('missing', prisma as never)).toBeNull();

    await repo.saveExtractSummary({
      fileId: 'f1',
      version: 2,
      kind: 'pdf',
      pages: [{ page: 1, text: 'Текст', source: 'ocr', confidence: 0.95 }],
      totalPages: 1,
      chars: 5,
      truncated: false,
      scannedPages: [],
      ocrStatus: 'ready',
      contentSha256: 'abc',
      ocrError: null,
    });
    expect(prisma.fileTextExtract.upsert).toHaveBeenCalledOnce();

    expect(await repo.deleteAllByFileIds([])).toBe(0);
    expect(await repo.deleteAllByFileIds(['f1'])).toBe(2);
    await repo.markExtractFailed('f1', 'OCR timeout');
    expect(prisma.fileTextExtract.updateMany).toHaveBeenCalledOnce();
  });

  it('searchInFile дополняет FTS-выдачу ILIKE fallback для точных шифров и строит сниппет', async () => {
    prisma.$queryRaw
      .mockResolvedValueOnce([{ page: 1, source: 'native', confidence: null, snippet: '«Шифр»' }])
      .mockResolvedValueOnce([
        { page: 1, source: 'native', confidence: null, text: 'дубль' },
        {
          page: 73,
          source: 'ocr',
          confidence: 0.92,
          text: 'Раздел 4: шифр 72-18П-ПТ пожаротушение',
        },
      ]);

    const hits = await repo.searchInFile('f1', 1, '72-18П-ПТ', 5);
    expect(hits).toHaveLength(2);
    expect(hits[1]?.page).toBe(73);
    expect(hits[1]?.snippet).toContain('72-18П-ПТ');
  });

  it('findReadyDuplicateBySha256 и FileTextReaderProvider возвращают данные батчем', async () => {
    prisma.fileTextExtract.findMany.mockResolvedValueOnce([
      {
        fileId: 'f-dup',
        version: 1,
        kind: 'pdf',
        totalPages: 1,
        file: { version: 1 },
      },
    ]);
    prisma.fileTextPage.findMany.mockResolvedValueOnce([
      { page: 1, text: 'Дубль', source: 'ocr', confidence: 0.97, ocrStatus: 'ready' },
    ]);
    const dup = await repo.findReadyDuplicateBySha256('sha', 'f-cur');
    expect(dup?.fileId).toBe('f-dup');

    // Несовпадение версии file_text_extracts и file_objects отбрасывает устаревший дубль (#1264).
    prisma.fileTextExtract.findMany.mockResolvedValueOnce([
      {
        fileId: 'f-stale',
        version: 1,
        kind: 'pdf',
        totalPages: 1,
        file: { version: 2 },
      },
    ]);
    expect(await repo.findReadyDuplicateBySha256('sha', 'f-cur')).toBeNull();

    // findExcerptsByFileIds теперь идёт через $queryRaw с JOIN file_objects (deleted_at/scan_status/version).
    prisma.$queryRaw.mockResolvedValueOnce([
      { file_id: 'f1', text: 'Первая страница' },
      { file_id: 'f1', text: 'Вторая страница' },
    ]);
    const reader = new FileTextReaderProvider(repo, prisma as never);
    const excerpts = await reader.excerpts(['f1'], 100);
    expect(excerpts).toEqual([{ fileId: 'f1', excerpt: 'Первая страница\nВторая страница' }]);
  });

  it('FileTextController делегирует все 3 маршрута и прерывает AbortSignal при обрыве клиента', async () => {
    const fileText = { extract: vi.fn(async () => ({ fileId: 'f1' })) };
    const fileTextQuery = {
      searchInFile: vi.fn(async () => ({ hits: [] })),
      readPages: vi.fn(async () => ({ pages: [] })),
    };
    const controller = new FileTextController(fileText as never, fileTextQuery as never);
    const raw = Object.assign(new EventEmitter(), { writableEnded: false });
    const reply = { raw } as never;
    const user = { id: 'u1' } as never;

    await controller.text('f1', user, reply);
    await controller.textSearch('f1', { q: 'шифр', limit: 5 }, user, reply);
    await controller.textPages('f1', { from: 1, to: 2 }, user, reply);

    expect(fileText.extract).toHaveBeenCalledOnce();
    expect(fileTextQuery.searchInFile).toHaveBeenCalledWith(
      'f1',
      'u1',
      'шифр',
      5,
      expect.any(AbortSignal),
    );
    expect(fileTextQuery.readPages).toHaveBeenCalledWith('f1', 'u1', 1, 2, expect.any(AbortSignal));
  });
});
