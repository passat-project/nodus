import { describe, expect, it, vi } from 'vitest';

import { FileTextReaderProvider } from './file-text-reader.provider.js';

describe('FileTextReaderProvider (#1246, #1251)', () => {
  it('readyPages батчево загружает готовые страницы, имена файлов и метаданные для чанкинга', async () => {
    const f1 = '11111111-1111-4111-8111-111111111111';
    const fDeleted = '22222222-2222-4222-8222-222222222222';
    const pagesRepo = { findExcerptsByFileIds: vi.fn(async () => []) };
    const prisma = {
      fileObject: {
        findMany: vi.fn(async () => [{ id: f1, name: 'договор.pdf', version: 2 }]),
      },
      fileTextExtract: {
        findMany: vi.fn(async () => [{ fileId: f1, kind: 'pdf', totalPages: 4 }]),
      },
      fileTextPage: {
        findMany: vi.fn(async () => [
          { fileId: f1, version: 1, page: 1, text: 'Устаревшая версия v1 не возвращается' },
          { fileId: f1, version: 2, page: 1, text: 'Первая страница договора' },
          { fileId: f1, version: 2, page: 2, text: '   ' },
          { fileId: f1, version: 2, page: 3, text: 'Третья страница приложения' },
          { fileId: fDeleted, version: 1, page: 1, text: 'Удалённый файл не возвращается' },
        ]),
      },
    };

    const provider = new FileTextReaderProvider(pagesRepo as never, prisma as never);
    expect(await provider.readyPages([])).toEqual([]);

    const ready = await provider.readyPages([f1, fDeleted, f1]);
    expect(prisma.fileObject.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ deletedAt: null, scanStatus: { not: 'infected' } }),
      }),
    );
    expect(ready).toEqual([
      {
        fileId: f1,
        fileName: 'договор.pdf',
        kind: 'pdf',
        totalPages: 4,
        pages: [
          { page: 1, text: 'Первая страница договора' },
          { page: 3, text: 'Третья страница приложения' },
        ],
      },
    ]);
  });
});
