import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';
import type { Redis } from 'ioredis';

import { DomainException } from '../../../core/errors/domain-exception.js';
import type { StorageFileUsageRecord } from '../../../core/ports/storage-usage.port.js';
import type { StorageUsageRegistry } from '../../../core/ports/storage-usage.registry.js';
import type {
  FileUsageIndexUpsertRow,
  RootFileAggRow,
  StorageIndexRepository,
} from './storage-index.repository.js';
import { StorageIndexService } from './storage-index.service.js';

/** Создаёт запись корневого файла для тестов индексации. */
function makeRootRow(id: string, overrides: Partial<RootFileAggRow> = {}): RootFileAggRow {
  return {
    id,
    ownerId: 'user-1',
    name: 'report.pdf',
    mime: 'application/pdf',
    size: 1000,
    versionCount: 2,
    versionsBytes: 2500n,
    derivativesBytes: 300n,
    ...overrides,
  };
}

/** Собирает StorageIndexService с моками репозитория, реестра и опционального Redis. */
function buildService(opts?: { redis?: unknown }) {
  const repo = {
    countIndexAndRootFiles: vi.fn(async () => ({ indexCount: 0, filesCount: 0 })),
    findUnindexedTrashedRootIds: vi.fn(async () => [] as string[]),
    loadRootFilesWithAggregates: vi.fn(async () => [] as RootFileAggRow[]),
    loadDerivedToRootMap: vi.fn(async () => new Map<string, string>()),
    upsertRows: vi.fn<(rows: FileUsageIndexUpsertRow[]) => Promise<void>>(async () => undefined),
    deleteOrphanIndexRows: vi.fn(async () => undefined),
  };
  const usageRegistry = {
    inspectFileIds: vi.fn(async () => new Map<string, StorageFileUsageRecord>()),
    collectAll: vi.fn(async () => new Map<string, StorageFileUsageRecord>()),
  };
  const service = new StorageIndexService(
    repo as unknown as StorageIndexRepository,
    usageRegistry as unknown as StorageUsageRegistry,
    opts?.redis as unknown as Redis | undefined,
  );
  return { service, repo, usageRegistry };
}

describe('StorageIndexService', () => {
  it('ensureIndexPopulated запускает переиндексацию только при наличии файлов и пустом индексе', async () => {
    const { service, repo } = buildService();
    repo.countIndexAndRootFiles.mockResolvedValueOnce({ indexCount: 5, filesCount: 5 });
    await service.ensureIndexPopulated();
    expect(repo.loadRootFilesWithAggregates).not.toHaveBeenCalled();

    repo.countIndexAndRootFiles.mockResolvedValueOnce({ indexCount: 0, filesCount: 2 });
    await service.ensureIndexPopulated();
    expect(repo.loadRootFilesWithAggregates).toHaveBeenCalledTimes(1);
    expect(repo.deleteOrphanIndexRows).toHaveBeenCalledTimes(1);
  });

  it('indexUnindexedTrashFiles пропускает пустой результат и доиндексирует найденные IDs', async () => {
    const { service, repo, usageRegistry } = buildService();
    repo.findUnindexedTrashedRootIds.mockResolvedValueOnce([]);
    await service.indexUnindexedTrashFiles();
    expect(repo.loadRootFilesWithAggregates).not.toHaveBeenCalled();

    repo.findUnindexedTrashedRootIds.mockResolvedValueOnce(['root-trash-1']);
    repo.loadRootFilesWithAggregates.mockResolvedValueOnce([makeRootRow('root-trash-1')]);
    await service.indexUnindexedTrashFiles();
    expect(repo.findUnindexedTrashedRootIds).toHaveBeenCalledWith(500);
    expect(usageRegistry.inspectFileIds).toHaveBeenCalledWith(['root-trash-1']);
    expect(repo.upsertRows).toHaveBeenCalledTimes(1);
  });

  it('reindexFileIds возвращает 0 для пустого массива и пропускает чанк без найденных корней', async () => {
    const { service, repo, usageRegistry } = buildService();
    expect(await service.reindexFileIds([])).toBe(0);
    expect(repo.loadRootFilesWithAggregates).not.toHaveBeenCalled();

    repo.loadRootFilesWithAggregates.mockResolvedValueOnce([]);
    expect(await service.reindexFileIds(['missing-1', 'missing-1'])).toBe(0);
    expect(repo.loadRootFilesWithAggregates).toHaveBeenCalledWith(['missing-1']);
    expect(usageRegistry.inspectFileIds).not.toHaveBeenCalled();
  });

  it('reindexFileIds батчит >500 уникальных IDs, пробрасывает дериваты на корни и пишет privacyDomains', async () => {
    const { service, repo, usageRegistry } = buildService();
    const ids = Array.from({ length: 505 }, (_, i) => `file-${i}`);

    repo.loadRootFilesWithAggregates
      .mockResolvedValueOnce([makeRootRow('file-0', { versionCount: 0, versionsBytes: 500n })])
      .mockResolvedValueOnce([makeRootRow('file-500')]);
    repo.loadDerivedToRootMap
      .mockResolvedValueOnce(new Map([['derived-webp-1', 'file-0']]))
      .mockResolvedValueOnce(new Map());

    usageRegistry.inspectFileIds
      .mockResolvedValueOnce(
        new Map([
          [
            'derived-webp-1',
            {
              fileId: 'derived-webp-1',
              source: 'kb',
              contextId: null,
              contextLabel: 'Статья Базы знаний',
              locked: false,
              confidential: false,
              privacyDomains: ['restricted_kb'],
            },
          ],
        ]),
      )
      .mockResolvedValueOnce(new Map());

    const updated = await service.reindexFileIds([...ids, 'file-0']);
    expect(updated).toBe(2);
    expect(repo.loadRootFilesWithAggregates).toHaveBeenNthCalledWith(1, ids.slice(0, 500));
    expect(repo.loadRootFilesWithAggregates).toHaveBeenNthCalledWith(2, ids.slice(500));
    expect(usageRegistry.inspectFileIds).toHaveBeenNthCalledWith(1, ['file-0', 'derived-webp-1']);

    const firstUpsert = vi.mocked(repo.upsertRows).mock.calls[0]![0];
    expect(firstUpsert[0]).toMatchObject({
      fileId: 'file-0',
      source: 'kb',
      category: 'pdf_cad',
      confidential: true,
      privacyDomains: ['restricted_kb'],
      versionsBytes: 0n,
      derivativesBytes: 300n,
      totalBytes: 1300n,
      versionCount: 1,
    });
    const secondUpsert = vi.mocked(repo.upsertRows).mock.calls[1]![0];
    expect(secondUpsert[0]).toMatchObject({
      fileId: 'file-500',
      source: 'orphan',
      confidential: false,
      privacyDomains: [],
      versionsBytes: 1500n,
      totalBytes: 2800n,
      versionCount: 2,
    });
  });

  it('reindexAll перебирает keyset-батчи по 2000 записей и удаляет осиротевшие строки', async () => {
    const { service, repo, usageRegistry } = buildService();
    const firstPage = Array.from({ length: 2000 }, (_, i) =>
      makeRootRow(`root-${String(i).padStart(4, '0')}`),
    );
    const secondPage = [makeRootRow('root-last')];

    repo.loadRootFilesWithAggregates
      .mockResolvedValueOnce(firstPage)
      .mockResolvedValueOnce(secondPage);
    usageRegistry.collectAll.mockResolvedValueOnce(
      new Map([
        [
          'root-0000',
          {
            fileId: 'root-0000',
            source: 'letter',
            contextId: 'letter-1',
            contextLabel: 'Письмо №1',
            locked: true,
            confidential: true,
            privacyDomains: ['letter_confidential'],
          },
        ],
      ]),
    );

    const res = await service.reindexAll();
    expect(res.indexedCount).toBe(2001);
    expect(repo.loadRootFilesWithAggregates).toHaveBeenNthCalledWith(1, undefined, {
      afterId: undefined,
      limit: 2000,
      createdBefore: expect.any(Date),
    });
    expect(repo.loadRootFilesWithAggregates).toHaveBeenNthCalledWith(2, undefined, {
      afterId: 'root-1999',
      limit: 2000,
      createdBefore: expect.any(Date),
    });
    // Первая страница 2000 строк бьётся на 4 чанка по 500 + 1 чанк второй страницы.
    expect(repo.upsertRows).toHaveBeenCalledTimes(5);
    expect(repo.deleteOrphanIndexRows).toHaveBeenCalledTimes(1);
  });

  it('reindexAll обрабатывает занятый Redis-лок (409 или silentIfBusy) и снимает лок при ошибке', async () => {
    const busyRedis = {
      status: 'ready',
      set: vi.fn(async () => null),
      eval: vi.fn(async () => 1),
    };
    const busy = buildService({ redis: busyRedis });
    await expect(busy.service.reindexAll()).rejects.toMatchObject({
      code: ErrorCode.STORAGE_REINDEX_IN_PROGRESS,
      httpStatus: 409,
    });
    await expect(busy.service.reindexAll()).rejects.toBeInstanceOf(DomainException);

    const silent = await busy.service.reindexAll({ silentIfBusy: true });
    expect(silent.indexedCount).toBe(0);

    const failingRedis = {
      status: 'ready',
      set: vi.fn(async () => 'OK'),
      eval: vi.fn(async () => 1),
    };
    const failing = buildService({ redis: failingRedis });
    failing.usageRegistry.collectAll.mockRejectedValueOnce(new Error('db failure'));
    await expect(failing.service.reindexAll()).rejects.toThrow('db failure');
    expect(failingRedis.eval).toHaveBeenCalledTimes(1);
  });
});
