import { describe, expect, it, vi } from 'vitest';

import { FilesRepository, type FileObjectRow } from './files.repository.js';

function makeFileRow(overrides: Partial<FileObjectRow> = {}): FileObjectRow {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    ownerId: '00000000-0000-4000-8000-000000000002',
    bucket: 'nodus-files',
    key: 'files/f1',
    blobId: null,
    version: 1,
    name: 'avatar.webp',
    mime: 'image/webp',
    size: 1024,
    scanStatus: 'clean',
    derivedFrom: null,
    createdAt: new Date(),
    ...overrides,
  };
}

describe('FilesRepository LRU-кэш метаданных (#1431)', () => {
  it('кэширует чистые файлы, не кэширует заражённые и сбрасывает кэш при новой версии/удалении', async () => {
    const cleanRow = makeFileRow();
    const infectedRow = makeFileRow({
      id: '00000000-0000-4000-8000-000000000099',
      scanStatus: 'infected',
    });
    const findFirst = vi.fn(async ({ where }: { where: { id: string } }) =>
      where.id === infectedRow.id ? infectedRow : cleanRow,
    );
    const deleteMany = vi.fn(async () => ({ count: 1 }));
    const prisma = { fileObject: { findFirst, deleteMany } };
    const repo = new FilesRepository(prisma as never);

    // Повторный findById попадает в LRU-кэш.
    expect(await repo.findById(cleanRow.id)).toEqual(cleanRow);
    expect(await repo.findById(cleanRow.id)).toEqual(cleanRow);
    expect(findFirst).toHaveBeenCalledTimes(1);

    // Заражённый файл никогда не кладётся в кэш.
    expect(await repo.findById(infectedRow.id)).toEqual(infectedRow);
    expect(await repo.findById(infectedRow.id)).toEqual(infectedRow);
    expect(findFirst).toHaveBeenCalledTimes(3);

    // saveVersion НЕ сбрасывает metaCache до COMMIT (фикс F3): кэш сбрасывается
    // вызывающим сервисом явно через invalidateMetaCache строго после транзакции.
    const tx = {
      fileVersion: { create: vi.fn(async () => ({ id: 'v2', version: 2 })) },
      fileObject: { update: vi.fn(async () => cleanRow) },
    };
    await repo.saveVersion(tx as never, {
      fileObjectId: cleanRow.id,
      version: 2,
      key: 'files/f1-v2',
      blobId: '00000000-0000-4000-8000-0000000000b2',
      size: 2048,
      mime: 'image/webp',
      sourceKey: 's',
      sourceLastsave: null,
    });
    await repo.findById(cleanRow.id);
    expect(findFirst).toHaveBeenCalledTimes(3);

    // Пост-коммитный сброс metaCache заставляет прочитать свежую строку из БД.
    repo.invalidateMetaCache([cleanRow.id]);
    await repo.findById(cleanRow.id);
    expect(findFirst).toHaveBeenCalledTimes(4);
  });
});
