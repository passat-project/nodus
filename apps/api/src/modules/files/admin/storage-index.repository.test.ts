import { describe, expect, it, vi } from 'vitest';

import type { PrismaService } from '../../../core/database/prisma.service.js';
import {
  StorageIndexRepository,
  type FileUsageIndexUpsertRow,
} from './storage-index.repository.js';

/** Собирает StorageIndexRepository с моком PrismaService. */
function makeRepo() {
  const prisma = {
    fileUsageIndex: { count: vi.fn(async () => 12) },
    fileObject: { count: vi.fn(async () => 15) },
    $queryRaw: vi.fn(async (): Promise<unknown[]> => []),
    $executeRaw: vi.fn(async () => 0),
  };
  return {
    repo: new StorageIndexRepository(prisma as unknown as PrismaService),
    prisma,
  };
}

/** Извлекает SQL-шаблон и параметры из вызова tagged-шаблона Prisma.sql. */
function extractSqlCall(mockFn: ReturnType<typeof vi.fn>, callIndex = 0) {
  const sqlArg = mockFn.mock.calls[callIndex]![0] as {
    strings: readonly string[];
    values: readonly unknown[];
  };
  return {
    sqlText: sqlArg.strings.join(' ? '),
    values: sqlArg.values,
  };
}

describe('StorageIndexRepository', () => {
  it('countIndexAndRootFiles запрашивает счётчики индекса и корневых файлов', async () => {
    const { repo, prisma } = makeRepo();
    expect(await repo.countIndexAndRootFiles()).toEqual({ indexCount: 12, filesCount: 15 });
    expect(prisma.fileObject.count).toHaveBeenCalledWith({ where: { derivedFrom: null } });
  });

  it('loadRootFilesWithAggregates формирует keyset-пагинацию и фильтр onlyIds', async () => {
    const { repo, prisma } = makeRepo();
    const sampleRows = [
      {
        id: 'f-1',
        ownerId: 'u-1',
        name: 'doc.pdf',
        mime: 'application/pdf',
        size: 100,
        versionCount: 1,
        versionsBytes: 100n,
        derivativesBytes: 0n,
      },
    ];
    prisma.$queryRaw.mockResolvedValueOnce(sampleRows).mockResolvedValueOnce(sampleRows);

    const paged = await repo.loadRootFilesWithAggregates(undefined, {
      afterId: '00000000-0000-4000-8000-000000000001',
      limit: 2000,
    });
    expect(paged).toEqual(sampleRows);
    const pagedSql = extractSqlCall(prisma.$queryRaw, 0);
    expect(pagedSql.sqlText).toContain('fo.id >');
    expect(pagedSql.sqlText).toContain('LIMIT');
    expect(
      pagedSql.values.flatMap((v) =>
        v && typeof v === 'object' && 'values' in v ? (v as { values: unknown[] }).values : [v],
      ),
    ).toContain(2000);

    await repo.loadRootFilesWithAggregates(['00000000-0000-4000-8000-000000000002']);
    const filteredSql = extractSqlCall(prisma.$queryRaw, 1);
    expect(filteredSql.sqlText).toContain('selected_roots');
  });

  it('upsertRows пропускает пустой список и передаёт массивы колонок и privacy_domains в unnest', async () => {
    const { repo, prisma } = makeRepo();
    await repo.upsertRows([]);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();

    const now = new Date('2026-12-20T12:00:00.000Z');
    const rows: FileUsageIndexUpsertRow[] = [
      {
        fileId: 'f-1',
        ownerId: 'u-1',
        source: 'letter',
        category: 'pdf_cad',
        contextId: 'l-1',
        contextLabel: 'Письмо №10',
        locked: true,
        confidential: true,
        privacyDomains: ['letter_confidential', 'secret_project'],
        versionsBytes: 200n,
        derivativesBytes: 50n,
        totalBytes: 1250n,
        versionCount: 2,
        indexedAt: now,
      },
      {
        fileId: 'f-2',
        ownerId: 'u-2',
        source: 'orphan',
        category: 'other',
        contextId: null,
        contextLabel: null,
        locked: false,
        confidential: false,
        privacyDomains: [],
        versionsBytes: 0n,
        derivativesBytes: 0n,
        totalBytes: 500n,
        versionCount: 1,
        indexedAt: now,
      },
    ];

    await repo.upsertRows(rows);
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const call = extractSqlCall(prisma.$executeRaw, 0);
    expect(call.sqlText).toContain('INSERT INTO file_usage_index');
    expect(call.sqlText).toContain('ON CONFLICT (file_id) DO UPDATE');
    expect(call.values).toEqual([
      ['f-1', 'f-2'],
      ['u-1', 'u-2'],
      ['letter', 'orphan'],
      ['pdf_cad', 'other'],
      ['l-1', null],
      ['Письмо №10', null],
      [true, false],
      [true, false],
      ['["letter_confidential","secret_project"]', '[]'],
      [200n, 0n],
      [50n, 0n],
      [1250n, 500n],
      [2, 1],
      [now, now],
    ]);
  });

  it('loadDerivedToRootMap строит карту derivedId -> rootId с фильтром и без него', async () => {
    const { repo, prisma } = makeRepo();
    prisma.$queryRaw
      .mockResolvedValueOnce([
        { id: 'd-1', rootId: 'r-1' },
        { id: 'd-2', rootId: 'r-1' },
      ])
      .mockResolvedValueOnce([{ id: 'd-3', rootId: 'r-2' }]);

    const allMap = await repo.loadDerivedToRootMap();
    expect([...allMap.entries()]).toEqual([
      ['d-1', 'r-1'],
      ['d-2', 'r-1'],
    ]);

    const filteredMap = await repo.loadDerivedToRootMap(['r-2']);
    expect([...filteredMap.entries()]).toEqual([['d-3', 'r-2']]);
  });

  it('deleteOrphanIndexRows, findUnindexedTrashedRootIds, findKnownS3Keys и readPgTableSizes работают корректно', async () => {
    const { repo, prisma } = makeRepo();

    await repo.deleteOrphanIndexRows();
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);

    prisma.$queryRaw.mockResolvedValueOnce([{ id: 'trash-1' }, { id: 'trash-2' }]);
    expect(await repo.findUnindexedTrashedRootIds(100)).toEqual(['trash-1', 'trash-2']);

    expect(await repo.findKnownS3Keys([])).toEqual(new Set());
    prisma.$queryRaw.mockResolvedValueOnce([{ key: 'files/a' }, { key: 'files/b' }]);
    expect(await repo.findKnownS3Keys(['files/a', 'files/b', 'files/c'])).toEqual(
      new Set(['files/a', 'files/b']),
    );

    prisma.$queryRaw
      .mockResolvedValueOnce([{ bytes: 123456n }])
      .mockResolvedValueOnce([{ relname: 'file_objects', bytes: 50000n }]);
    expect(await repo.readPgTableSizes()).toEqual({
      totalBytes: 123456,
      tables: [{ relname: 'file_objects', bytes: 50000 }],
    });

    prisma.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    expect(await repo.readPgTableSizes()).toEqual({ totalBytes: 0, tables: [] });
  });
});
